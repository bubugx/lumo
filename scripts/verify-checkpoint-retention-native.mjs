import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

// An isolated real WebKit/SQLite/Git host. Only persisted timestamps are aged;
// the production sixty-second maintenance loop performs the actual cleanup.
const manifestScenario = process.env.LUMO_QA_MANIFEST_DEDUP === "1";
const nativePlatform =
  process.platform === "darwin"
    ? "macOS"
    : process.platform === "linux"
      ? "Linux"
      : process.platform;
const identifier = manifestScenario
  ? "studio.lumo.qa.checkpoint-manifests"
  : "studio.lumo.qa.checkpoint-retention";
const root = join(homedir(), ".lumo/instances", identifier);
const output = resolve("work/deploy/checkpoint-retention-native");
await rm(root, { recursive: true, force: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-retention-"));
const project = join(temp, "project"),
  log = join(temp, "turns.jsonl"),
  history = join(temp, "history.json");
await mkdir(project);
await writeFile(log, "");
await writeFile(join(project, "notes.md"), "# baseline\n");
await writeFile(join(project, "deleted.txt"), "preserved before execution\n");
const git = (args) => execFileSync("git", args, { cwd: project, encoding: "utf8" });
for (const args of [
  ["init"],
  ["config", "user.name", "QA"],
  ["config", "user.email", "qa@example.test"],
  ["add", "."],
  ["commit", "-m", "baseline"],
])
  git(args);
const database = join(root, "host-runtime/host.sqlite");
const sql = (query, read = true) =>
  execFileSync(
    "sqlite3",
    [
      "-json",
      pathToFileURL(database).href + "?mode=rw",
      (read ? "PRAGMA query_only=ON; " : "") + query,
    ],
    { encoding: "utf8" },
  );
const rows = (query) => JSON.parse(sql(query) || "[]");
let finish, native, index, head, status, refs, ledger, legacyBodies;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  try {
    if (req.url === "/legacy") {
      const checkpoints = rows("SELECT id,document,manifest FROM task_checkpoints");
      assert.equal(checkpoints.length, 2);
      legacyBodies = checkpoints.map((row) => {
        const record = JSON.parse(row.document),
          reference = JSON.parse(row.manifest);
        assert.equal(reference.storage, "git-manifest-v1");
        assert.equal(reference.commit, record.commit);
        const body = git(["cat-file", "blob", record.commit + ":manifest.json"]);
        assert.match(row.id, /^[a-f0-9-]{36}$/);
        sql(
          `UPDATE task_checkpoints SET manifest=CAST(X'${Buffer.from(body).toString("hex")}' AS TEXT) WHERE id='${row.id}';`,
          false,
        );
        return { id: row.id, body };
      });
      res.end(JSON.stringify({ converted: true }));
      return;
    }
    if (req.url === "/verify-dedup") {
      const checkpoints = rows("SELECT id,document,manifest FROM task_checkpoints");
      if (!checkpoints.every((row) => JSON.parse(row.manifest).storage === "git-manifest-v1")) {
        res.end(JSON.stringify({ done: false }));
        return;
      }
      for (const row of checkpoints) {
        const record = JSON.parse(row.document);
        assert.equal(record.state, "captured");
        assert.equal(
          git(["cat-file", "blob", record.commit + ":manifest.json"]),
          legacyBodies.find((r) => r.id === row.id).body,
        );
      }
      assert.equal(
        JSON.parse(await readFile(join(root, "workspace.json"), "utf8")).sessions.length,
        1,
      );
      res.end(JSON.stringify({ done: true }));
      return;
    }
    if (req.url === "/age") {
      const checkpoints = rows("SELECT document FROM task_checkpoints").map((r) =>
        JSON.parse(r.document),
      );
      assert.equal(checkpoints.length, 2);
      assert(checkpoints.every((c) => c.state === "captured"));
      const workspace = JSON.parse(await readFile(join(root, "workspace.json"), "utf8"));
      assert.equal(workspace.sessions.length, 0);
      assert.equal(
        workspace.hostEventCursor,
        rows("SELECT MAX(sequence) AS head FROM host_events")[0].head,
      );
      refs = checkpoints.map((c) => c.reference);
      index = await readFile(join(project, ".git/index"));
      head = git(["rev-parse", "HEAD"]);
      status = git(["status", "--porcelain=v1", "-z"]);
      ledger = rows("SELECT ledger FROM task_checkpoint_activities LIMIT 1")[0]?.ledger;
      const old = Date.now() - 31 * 86400000;
      sql(
        `BEGIN IMMEDIATE; UPDATE task_checkpoints SET document=json_set(document,'$.createdAt',${old}); INSERT INTO task_checkpoint_retention(run_id,observed_at) SELECT DISTINCT run_id,${old} FROM task_checkpoints WHERE true ON CONFLICT(run_id) DO UPDATE SET observed_at=excluded.observed_at; COMMIT;`,
        false,
      );
      res.end(JSON.stringify({ aged: true }));
      return;
    }
    if (req.url === "/verify") {
      const documents = rows("SELECT document FROM task_checkpoints").map((r) =>
        JSON.parse(r.document),
      );
      if (!documents.every((c) => c.state === "expired")) {
        res.end(JSON.stringify({ done: false }));
        return;
      }
      if (rows("SELECT COUNT(*) AS count FROM task_checkpoint_retention")[0].count) {
        res.end(JSON.stringify({ done: false }));
        return;
      }
      assert(refs.every((ref) => !git(["for-each-ref", "--format=%(refname)", ref])));
      assert.deepEqual(await readFile(join(project, ".git/index")), index);
      assert.equal(git(["rev-parse", "HEAD"]), head);
      assert.equal(git(["status", "--porcelain=v1", "-z"]), status);
      assert.equal(
        await readFile(join(project, "notes.md"), "utf8"),
        "# Agent 更新\n\n执行后的内容\n",
      );
      assert.equal(rows("SELECT COUNT(*) AS count FROM task_checkpoint_context")[0].count, 0);
      assert.equal(
        rows("SELECT COUNT(*) AS count FROM task_checkpoints WHERE manifest IS NOT NULL")[0].count,
        0,
      );
      assert.equal(
        rows("SELECT status FROM host_commands WHERE kind='agent.run'")[0].status,
        "succeeded",
      );
      assert.equal(JSON.parse(await readFile(history, "utf8"))["checkpoint-thread"].length, 1);
      res.end(JSON.stringify({ done: true }));
      return;
    }
    if (req.url === "/result") finish(JSON.parse(body));
    res.end("ok");
  } catch (error) {
    console.error("CHECK FAILED", req.url, error);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(error) }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const agent = {
  id: "codex",
  name: "保留策略验收",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/checkpoint-peer.mjs")],
  protocol: "codex",
  env: {
    LUMO_CHECKPOINT_PROJECT: project,
    LUMO_CHECKPOINT_LOG: log,
    LUMO_CHECKPOINT_HISTORY: history,
  },
  color: "#777",
};
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub,syncHostProjection}from'./lib/store';import{call}from'./lib/bridge';import{initializeTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const state=()=>useHub.getState(),wait=ms=>new Promise(r=>setTimeout(r,ms));
const check=(v,m)=>{if(!v)throw Error(m)};
const post=async(p,v)=>{const response=await fetch(${JSON.stringify(endpoint)}+p,{method:'POST',body:JSON.stringify(v)});if(!response.ok)throw Error(await response.text());return response;};
const until=async(fn,label,max=600)=>{for(let i=0;i<max;i++){const value=await fn();if(value)return value;await wait(100);}throw Error('等待超时：'+label+' / '+state().notice)};
(async()=>{try{
 useHub.setState({detect:async()=>{},scan:async()=>{},petEnabled:false});await state().init();
 useHub.setState({ready:true,init:async()=>{},agents:[${JSON.stringify(agent)}],detections:[{id:'codex',installed:true}],profiles:[],resources:[],roles:[],plugins:[],providerInstances:[],workspaces:[{id:'project',name:'检查点保留验收',path:${JSON.stringify(project)}}],sessions:[{id:'qa',name:'后台保留验收',workspaceId:'project',agentId:'codex',mode:'single',roleIds:[],profileId:'',nativeIds:{},messages:[],status:'idle',permissionMode:'full',created:Date.now()}],activeSession:'qa',activeWorkspace:'project',activityFloatEnabled:false,sidebarCollapsed:false,tool:null});
 createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
 await state().send('执行检查点保留验收');
 await until(()=>state().sessions[0]?.messages.some(m=>m.role==='assistant'&&m.runId&&m.status==='completed'),'实际任务完成');
 await until(async()=>{const c=await call('task_checkpoint_list',{sessionId:'qa'});return c.length===2&&c.every(c=>c.state==='captured');},'实际任务前后快照');
 if(${manifestScenario}){
  await syncHostProjection();
  const run=(await call('task_checkpoint_list',{sessionId:'qa'}))[0].runId;
  const before=JSON.stringify(await call('task_checkpoint_preview',{sessionId:'qa',runId:run}));
  const file=JSON.stringify(await call('task_checkpoint_file',{sessionId:'qa',runId:run,path:'notes.md'}));
  await post('/legacy',{});
  check(JSON.stringify(await call('task_checkpoint_preview',{sessionId:'qa',runId:run}))===before,'旧版清单差异不一致');
  await until(async()=>{const r=await(await post('/verify-dedup',{})).json();return r.done;},'生产后台迁移活跃历史',900);
  check(JSON.stringify(await call('task_checkpoint_preview',{sessionId:'qa',runId:run}))===before,'迁移后差异不一致');
  check(JSON.stringify(await call('task_checkpoint_file',{sessionId:'qa',runId:run,path:'notes.md'}))===file,'迁移后文件预览不一致');
 }
 await syncHostProjection();state().update({sessions:[],activeSession:''});await syncHostProjection();
 await until(async()=>{const s=await call('load_state');return s.sessions.length===0;},'删除会话已持久化');
 await post('/age',{});
 await until(async()=>{const r=await (await post('/verify',{})).json();return r.done;},'生产后台维护完成',900);
 await post('/result',{passed:true,engine:${JSON.stringify(`actual ${nativePlatform} WebKit / production store, IPC and maintenance timer / persistent CLI fixture`)},actualTaskSnapshots:true,deletedSessionProjection:true,productionSixtySecondTimer:true,expiredManifestRemoved:true,gitRefsReleased:true,indexAndHeadAndFilesUnmodified:true,nativeHistoryPreserved:true,receiptPreserved:true,...(${manifestScenario}?{newCapturesUseGitManifestReferences:true,legacyInlinePreviewPreserved:true,activeHistoryMigratedByProductionTimer:true,migratedFilePreviewPreserved:true}:{})});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-3000)});}})();`;
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [
      {
        name: "retention-native-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 检查点保留验收", width: 1220, height: 900 }] },
    }),
  );
  await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(
          () => reject(Error("native retention timeout")),
          manifestScenario ? 205000 : 125000,
        )),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    manifestScenario
      ? "work/agent-install-research/checkpoint-manifest-native-result.json"
      : "work/agent-install-research/checkpoint-retention-native-result.json",
    JSON.stringify({ ...report, checkedAt: new Date().toISOString() }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  console.log("PASS", report);
} finally {
  native?.kill();
  server.close();
  const base = join(homedir(), ".lumo/worktree-runtime");
  if (
    ledger?.startsWith(base + "/") &&
    /^\/[a-f0-9]{64}\/activity\.sqlite$/.test(ledger.slice(base.length))
  )
    await rm(dirname(ledger), { recursive: true, force: true });
  await rm(temp, { recursive: true, force: true });
}
