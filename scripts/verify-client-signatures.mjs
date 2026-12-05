import {existsSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createPublicKey,createHash,verify} from 'node:crypto';
import assert from 'node:assert/strict';
const config=JSON.parse(await readFile('apps/desktop/src-tauri/tauri.conf.json','utf8'));
const encodedKey=(await readFile(process.env.LUMO_UPDATER_PUBLIC_KEY_FILE || 'work/keys/lumo-updater.key.pub','utf8')).trim();
assert.equal(config.plugins.updater.pubkey.trim(), encodedKey, 'Default desktop builds must trust the production updater key');
assert.equal(config.plugins.updater.requireSignedVersion, true, 'Production builds must verify the signed version');
// Verify the actual embedded release key, including the already distributed client.
const desktopVersion=JSON.parse(await readFile('apps/desktop/package.json','utf8')).version;
const embeddedVersions=[...(existsSync('work/artifacts/Lumo-0.1.2-mac-arm64.zip')?['0.1.2']:[]),desktopVersion];
for(const version of embeddedVersions){
 const binary=execFileSync('unzip',['-p',`work/artifacts/Lumo-${version}-mac-arm64.zip`,'Lumo.app/Contents/MacOS/lumo'],{maxBuffer:256*1024*1024});
 assert.ok(binary.includes(Buffer.from(encodedKey)),`release ${version} embeds the same updater public key`);
}
const keyText=Buffer.from(encodedKey,'base64').toString();
const keyBytes=Buffer.from(keyText.trim().split('\n')[1],'base64');
const key=createPublicKey({format:'der',type:'spki',key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),keyBytes.subarray(10)])});
const updates=JSON.parse(await readFile('apps/web/public/downloads/updates.json','utf8'));
assert.ok(updates.artifacts.length > 0 && updates.artifacts.length <= 6, "release has supported update targets");
assert.equal(new Set(updates.artifacts.map(a => a.target)).size, updates.artifacts.length);
for(const artifact of updates.artifacts){
 const file=resolve('apps/web/public','.'+artifact.url);
 const data=await readFile(file);
 assert.equal(data.length,artifact.bytes);assert.equal(createHash('sha256').update(data).digest('hex'),artifact.sha256);
 const lines=Buffer.from(artifact.signature,'base64').toString().trim().split('\n');
 const signature=Buffer.from(lines[1],'base64');
 assert.ok(signature.subarray(2,10).equals(keyBytes.subarray(2,10)));
 assert.equal(signature.subarray(0,2).toString(),'ED');
 assert.ok(verify(null,createHash('blake2b512').update(data).digest(),key,signature.subarray(10)),'archive signature '+artifact.target);
 const comment=lines[2].replace(/^trusted comment: /,'');
 assert.ok(comment.split(/\s+/).includes('version:'+updates.version));
 assert.ok(verify(null,Buffer.concat([signature.subarray(10),Buffer.from(comment)]),key,Buffer.from(lines[3],'base64')),'version signature '+artifact.target);
 // A corrupted archive must fail before installation.
 const changed=Buffer.from(data);changed[changed.length-1]^=1;
 assert.equal(verify(null,createHash('blake2b512').update(changed).digest(),key,signature.subarray(10)),false);
 console.log('PASS immutable bytes, updater signature, signed version and tamper rejection: '+artifact.target);
}
await writeFile('work/deploy/workbench-signature-result.json',JSON.stringify({passed:true,version:updates.version,verifiedEmbeddedKeyVersions:embeddedVersions,targets:updates.artifacts.map(a=>a.target),checkedAt:new Date().toISOString()},null,2));
