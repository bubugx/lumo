// Operator publication through an already authorized server SSH connection.
// Reuses the same validation, immutable version rules and administrator audit
// as the HTTP publisher, without changing accounts or issuing login sessions.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  deploymentEnvironment,
  deploymentOrigin,
  deploymentHost,
  deploymentAdmin,
  deploymentSshArgs,
} from "./deployment-environment.mjs";
import {
  setClientReleaseStatus,
  validateClientRelease,
} from "../apps/server/src/client-updates.ts";
const environment = deploymentEnvironment();
const origin = deploymentOrigin(environment);
const metadata = JSON.parse(
  await readFile(
    resolve(environment.LUMO_CLIENT_OUTPUT || "apps/web/public/downloads", "updates.json"),
    "utf8",
  ),
);
const release = validateClientRelease(
  {
    version: metadata.version,
    notes: metadata.notes,
    artifacts: metadata.artifacts.map((a) => ({
      target: a.target,
      url: new URL(a.url, origin).href,
      signature: a.signature,
    })),
  },
  true,
);
const input = {
  release,
  verifyFiles: environment.LUMO_DOWNLOAD_METADATA_ONLY !== "1",
  checks: metadata.artifacts.map((a) => ({ target: a.target, bytes: a.bytes, sha256: a.sha256 })),
  admin: deploymentAdmin(environment),
};
const worker = `
import {randomUUID,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {validateClientRelease} from './apps/server/src/client-updates.ts';
const setClientReleaseStatus=${setClientReleaseStatus};
const input=${JSON.stringify(input)};
const release=validateClientRelease(input.release,true);
for(const artifact of input.verifyFiles ? release.artifacts : []){
 const response=await fetch(artifact.url,{redirect:'error',signal:AbortSignal.timeout(120000)});
 if(!response.ok)throw Error('Update artifact unavailable: '+artifact.target);
 const bytes=Buffer.from(await response.arrayBuffer()),expected=input.checks.find(a=>a.target===artifact.target);
 if(bytes.length!==expected.bytes||createHash('sha256').update(bytes).digest('hex')!==expected.sha256)throw Error('Update artifact checksum mismatch: '+artifact.target);
}
const db=new DatabaseSync(process.env.LUMO_SERVER_DB);
db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
try{
 const admin=db.prepare("SELECT id FROM users WHERE email=? AND role='admin'").get(input.admin.toLowerCase());
 if(!admin)throw Error('Existing deployment administrator required');
 let row=db.prepare('SELECT * FROM client_releases WHERE version=?').get(release.version);
 if(row && (!isDeepStrictEqual(JSON.parse(row.artifacts),release.artifacts)||row.notes!==release.notes))throw Error('Immutable release conflict');
 if(row?.status==='withdrawn')throw Error('This version was withdrawn; republish it in the admin console');
 const audit=(action,version)=>db.prepare('INSERT INTO audit(actor,action,target,created) VALUES(?,?,?,?)').run(admin.id,action,version,Date.now());
 if(!row){
  const id=randomUUID();
  db.prepare('INSERT INTO client_releases(id,version,notes,artifacts,created) VALUES(?,?,?,?,?)').run(id,release.version,release.notes,JSON.stringify(release.artifacts),Date.now());
  audit('client_release_created',release.version);row={id,status:'draft',version:release.version};
 }
 setClientReleaseStatus(db,row,'published',audit);
 db.exec('COMMIT');console.log(JSON.stringify({published:true,version:release.version,targets:release.artifacts.map(a=>a.target)}));
}catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
`;
await new Promise((done, reject) => {
  const args = [
    ...deploymentSshArgs(environment),
    deploymentHost(environment),
    "docker exec -i lumo-api-1 node --experimental-strip-types --input-type=module -",
  ];
  const child = spawn("ssh", args, { env: environment, stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.on("error", reject);
  child.stdin.end(worker);
  child.on("error", reject);
  child.on("exit", (code) =>
    code === 0 ? done() : reject(Error("Remote publication exited " + code)),
  );
});
