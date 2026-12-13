import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, writeFile, rm, mkdir, readdir, access } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const out = resolve("work/deploy/client-storage-qa");
await mkdir(out, { recursive: true });
const root = await mkdtemp(resolve(out, "private-"));
const run = (cmd, args) =>
  new Promise((r, j) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let o = "",
      e = "";
    p.stdout.on("data", (b) => (o += b));
    p.stderr.on("data", (b) => (e += b));
    p.on("exit", (c) => (c === 0 ? r(o) : j(Error(e || o))));
  });
const prepare = String.raw`
import sqlite3,pathlib,sys,json,hashlib,shutil,os
src=pathlib.Path.home()/'.lumo'; dst=pathlib.Path(sys.argv[1]); os.chmod(dst,0o700)
def digest(rows):
 def norm(x):return {'blob':x.hex()} if isinstance(x,bytes) else x
 return hashlib.sha256(json.dumps(sorted([list(map(norm,r)) for r in rows],key=repr),ensure_ascii=False,sort_keys=True).encode()).hexdigest()
expect=[]
def copydb(relative,mapping,tenant=None):
 path=src/relative
 if not path.is_file():return
 target=dst/relative;target.parent.mkdir(parents=True,exist_ok=True)
 old=sqlite3.connect(target.as_uri()+'?mode=ro&immutable=1',uri=True);os.chmod(target,0o600)
 for a,b in mapping.items():
  if old.execute('SELECT 1 FROM sqlite_master WHERE name=?',(a,)).fetchone():
   cols=[r[1] for r in old.execute('PRAGMA table_info("'+a+'")')]
   rows=old.execute('SELECT * FROM "'+a+'"').fetchall();expect.append({'table':b,'columns':cols,'count':len(rows),'digest':digest(rows),'tenant':tenant})
 old.close()
copydb('host-runtime/host.sqlite',{})
copydb('design.sqlite',{x:'design_'+x for x in ['projects','edits','commands','agent_projects']})
copydb('knowledge/index.sqlite',{x:'knowledge_'+x for x in ['collections','chunks','vectors']})
copydb('memory/memory.sqlite',{x:'memory_'+x for x in ['settings','turns','facts','fact_search','evidence','suppressed','ignored_turns','vectors','scene_search','recall_log']})
kv=[]
plugins=src/'plugins'
for p in plugins.iterdir() if plugins.is_dir() else []:
 if not p.is_dir() or p.name.startswith('.'):continue
 data=p/'data'
 if not data.is_dir():continue
 to=dst/'plugins'/p.name/'data';to.mkdir(parents=True,exist_ok=True)
 for f in data.glob('*.json'):
  if len(f.stem)==64:
   value=json.loads(f.read_text());shutil.copyfile(f,to/f.name);os.chmod(to/f.name,0o600);kv.append({'plugin':p.name,'hash':f.stem,'digest':hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False).encode()).hexdigest()})
 if (data/'project-grants.json').is_file():shutil.copyfile(data/'project-grants.json',to/'project-grants.json')
 copydb('plugins/'+p.name+'/data/requirements.sqlite',{'requirements':'requirement_documents','bindings':'requirement_bindings','commands':'requirement_commands'},p.name)
(dst/'expected.json').write_text(json.dumps({'tables':expect,'kv':kv}));print(json.dumps({'legacyTables':len(expect),'legacyRecords':sum(x['count'] for x in expect),'pluginSettings':len(kv)}))
`;
let before;
const native = spawn(
  "cargo",
  [
    "test",
    "--manifest-path",
    "apps/desktop/src-tauri/Cargo.toml",
    "--lib",
    "requirements::tests::fixture_rpc",
    "--",
    "--exact",
    "--ignored",
    "--nocapture",
  ],
  { env: { ...process.env, LUMO_REQUIREMENTS_QA_ROOT: root }, stdio: ["pipe", "pipe", "pipe"] },
);
let readyR, readyJ;
const ready = new Promise((r, j) => {
  readyR = r;
  readyJ = j;
});
const pending = new Map();
let log = "";
native.stderr.on("data", (b) => (log += b));
native.on("exit", (c) => {
  if (c) readyJ(Error(log));
});
createInterface({ input: native.stdout }).on("line", (l) => {
  if (l.includes("REQUIREMENTS_QA_READY")) readyR();
  const i = l.indexOf("REQUIREMENTS_QA {");
  if (i < 0) return;
  const m = JSON.parse(l.slice(i + 16)),
    p = pending.get(m.id);
  if (p) {
    pending.delete(m.id);
    void (m.error ? p.j(Error(m.error)) : p.r(m.result));
  }
});
const rpc = (action, args = {}) =>
  new Promise((r, j) => {
    const id = Date.now() + ":" + Math.random();
    pending.set(id, { r, j });
    native.stdin.write(JSON.stringify({ id, action, args }) + "\n");
  });
try {
  await ready;
  const relatives = [
    "host-runtime/host.sqlite",
    "design.sqlite",
    "knowledge/index.sqlite",
    "memory/memory.sqlite",
  ];
  for (const p of await readdir(resolve(homedir(), ".lumo/plugins"), { withFileTypes: true }))
    if (p.isDirectory()) relatives.push("plugins/" + p.name + "/data/requirements.sqlite");
  for (const relative of relatives) {
    const source = resolve(homedir(), ".lumo", relative);
    if (
      await access(source).then(
        () => true,
        () => false,
      )
    )
      await rpc("backup", { source, destination: resolve(root, relative) });
  }
  before = JSON.parse(await run("python3", ["-c", prepare, root]));
  const installed = process.env.LUMO_VERIFY_INSTALLED_STORAGE === "1";
  if (!installed) {
    await rpc("initialize");
    await rpc("initialize");
  }
  const verify = String.raw`
import sqlite3,pathlib,sys,json,hashlib
root=pathlib.Path(sys.argv[1]);expected=json.loads((root/'expected.json').read_text());db=sqlite3.connect(root/'host-runtime/host.sqlite')
def digest(rows):
 def norm(x):return {'blob':x.hex()} if isinstance(x,bytes) else x
 return hashlib.sha256(json.dumps(sorted([list(map(norm,r)) for r in rows],key=repr),ensure_ascii=False,sort_keys=True).encode()).hexdigest()
for t in expected['tables']:
 sql='SELECT '+','.join('"'+x+'"' for x in t['columns'])+' FROM "'+t['table']+'"'
 rows=db.execute(sql+(' WHERE plugin=?' if t['tenant'] else ''),[t['tenant']] if t['tenant'] else []).fetchall()
 assert len(rows)==t['count'] and digest(rows)==t['digest'],t['table']+' migration mismatch'
for k in expected['kv']:
 row=db.execute("SELECT value FROM plugin_records WHERE plugin=? AND collection='default' AND key_hash=?",(k['plugin'],k['hash'])).fetchone()
 assert row and hashlib.sha256(json.dumps(json.loads(row[0]),sort_keys=True,ensure_ascii=False).encode()).hexdigest()==k['digest'],'plugin record mismatch'
assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
assert not db.execute('PRAGMA foreign_key_check').fetchall()
snapshots=[pathlib.Path(backup) for source,backup in db.execute('SELECT source,backup FROM client_migrations') if source.endswith('.sqlite')]
assert all(p.is_file() for p in snapshots),'migration snapshot missing'
print(json.dumps({'passed':True,'verifiedTables':len(expected['tables']),'verifiedPluginRecords':len(expected['kv']),'migrationReceipts':db.execute('SELECT COUNT(*) FROM client_migrations').fetchone()[0],'backupSnapshots':len(snapshots),'integrity':'ok','foreignKeys':'ok','repeatedStartup':'no duplicate imports'}))
`;
  const after = JSON.parse(await run("python3", ["-c", verify, root]));
  assert.equal(after.passed, true);
  if (installed) delete after.repeatedStartup;
  const report = {
    ...before,
    ...after,
    mode: installed ? "Verify migrated installed client" : "Migration rehearsal",
    checkedAt: new Date().toISOString(),
    dataSource:
      "Read-only online backups of the locally installed client. Source files and user values are never modified or logged.",
  };
  await writeFile(
    resolve(out, installed ? "installed-result.json" : "result.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(report);
} finally {
  native.stdin.end();
  await new Promise((r) => native.once("exit", r));
  await writeFile(resolve(out, "native.log"), log);
  await rm(root, { recursive: true, force: true });
}
