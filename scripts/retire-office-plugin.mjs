import { spawnSync } from "node:child_process";
import {
  deploymentAdmin,
  deploymentEnvironment,
  deploymentHost,
  deploymentOrigin,
  deploymentSshArgs,
} from "./deployment-environment.mjs";

// Withdraw every version in place; preserve release records and usage history.
const environment = deploymentEnvironment();
const origin = deploymentOrigin(environment);
const script = `
import { DatabaseSync } from 'node:sqlite';
if (!process.env.LUMO_SERVER_DB) throw Error('LUMO_SERVER_DB is not configured');
const db = new DatabaseSync(process.env.LUMO_SERVER_DB);
try {
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  const admin = db.prepare("SELECT id FROM users WHERE email=? AND role='admin'").get(${JSON.stringify(deploymentAdmin(environment).toLowerCase())});
  if (!admin) throw Error('Configured administrator does not exist');
  const before = db.prepare("SELECT version,status FROM releases WHERE plugin_id='lumo.office'").all();
  const now = Date.now();
  db.prepare("UPDATE releases SET status='withdrawn',review_notes='协作办公室已停止提供',reviewed_at=? WHERE plugin_id='lumo.office'").run(now);
  db.prepare("UPDATE plugins SET status='withdrawn',updated=? WHERE id='lumo.office'").run(now);
  if (before.some(row => row.status !== 'withdrawn'))
    db.prepare('INSERT INTO audit(actor,action,target,created) VALUES(?,?,?,?)').run(admin.id,'withdrawn','lumo.office:all-versions',now);
  db.exec('COMMIT');
  console.log(JSON.stringify({id:'lumo.office',before,after:db.prepare("SELECT version,status FROM releases WHERE plugin_id='lumo.office'").all()}));
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
} finally { db.close(); }
`;
const result = spawnSync(
  "ssh",
  [
    ...deploymentSshArgs(environment),
    deploymentHost(environment),
    "docker exec -i lumo-api-1 node --experimental-strip-types --input-type=module -",
  ],
  { env: environment, input: script, encoding: "utf8", timeout: 60000 },
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) throw result.error;
if (result.status !== 0) throw Error(`Office withdrawal exited ${result.status}`);

const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(15000) });
const catalog = await request("/v1/plugins");
if (!catalog.ok || (await catalog.json()).plugins.some((p) => p.id === "lumo.office"))
  throw Error("Office is still available in the public catalog");
if ((await request("/v1/plugins/lumo.office")).status !== 404)
  throw Error("Office version details are still available");
const updates = await request("/v1/plugins/updates", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ installed: [{ id: "lumo.office", version: "0.0.1" }] }),
});
if (!updates.ok || (await updates.json()).updates.some((p) => p.id === "lumo.office"))
  throw Error("Office is still offered by the update endpoint");
console.log("Verified: office is absent from catalog, version details and updates");
