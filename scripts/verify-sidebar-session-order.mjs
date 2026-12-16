import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";

// Real SessionList, navigation selector, store and styles. Only task state is
// simulated; this never starts a CLI or changes the installed workspace.
const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const baseline = process.argv.includes("--baseline");
const output = resolve(option("--output", "work/deploy/sidebar-session-order"));
const temporaryRoot = option("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, "sidebar-session-order-"));
const original = baseline
  ? execFileSync("git", ["show", "HEAD:apps/desktop/src/components/SessionList.tsx"], {
      encoding: "utf8",
    })
  : undefined;
const source = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SessionList} from './components/SessionList';
import {createNavigationSelector} from './lib/navigation-sessions';
import {useHub} from './lib/store';
import {initial} from './lib/hub-defaults';
import './styles.less';import './theme.less';
const make=(id,name,workspaceId='lumo',extra={})=>({id,name,workspaceId,created:1,mode:'single',agentId:'codex',status:'idle',messages:[],profileId:'',nativeIds:{},roleIds:[],...extra});
const workspaces=[{id:'pinned',name:'固定项目',path:'/qa/pinned',pinnedAt:1},{id:'lumo',name:'Lumo',path:'/qa/lumo'},{id:'other',name:'另一项目',path:'/qa/other'},{id:'computer/qa/project',name:'远程项目',path:''}];
const sessions=[make('history-a','历史任务一'),make('history-b','历史任务二'),make('history-c','历史任务三'),make('run-a','自动化任务闭环方案设计'),make('run-b','接入 Skydive 电脑操作插件 · 分支'),make('run-c','优化执行任务提示的单行显示'),make('history-d','历史任务四'),make('pinned-chat','固定会话','lumo',{pinnedAt:1}),make('archived','已归档会话','lumo',{archivedAt:1}),make('scheduled','定时后台任务','lumo',{scheduleId:'schedule'}),make('other-idle','另一项目历史','other'),make('other-run','另一项目执行任务','other'),make('recent','无项目会话',''),make('computer/qa/idle','远程历史任务','computer/qa/project'),make('computer/qa/run','远程执行任务','computer/qa/project')];
let saved;try{saved=JSON.parse(localStorage.getItem('lumo-preview'))}catch{}
useHub.setState({...initial,...saved,workspaces:saved?.workspaces||workspaces,sessions:saved?.sessions||sessions,activeSession:'history-b',ready:true});
const navigation=createNavigationSelector();
window.__qa={hub:useHub,status(changes){const hub=useHub.getState();hub.update({sessions:hub.sessions.map(session=>changes[session.id]?{...session,status:changes[session.id]}:session)});},save:()=>useHub.getState().save()};
function Fixture(){const state=useHub();const [version,remount]=useState(0);window.__qa.remount=()=>remount(value=>value+1);return <div style={{display:'flex',height:'100vh',background:'var(--bg)'}}><aside className='sidebar' style={{width:340,flex:'0 0 340px',position:'relative',padding:12,overflowY:'auto'}}><SessionList key={version} sessions={navigation(state)} workspaces={state.workspaces} activeId={state.activeSession} onSelect={id=>state.update({activeSession:id})} onAddProject={()=>{}}/></aside><main style={{padding:32}}><h1>项目内会话排序验收</h1><p>原始组件与状态投影；执行状态使用隔离数据。</p></main></div>}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
let server, browser;
const evidence = { passed: false, baseline, checks: [], screenshots: [], errors: [] };
const pass = (name, details = {}) => {
  evidence.checks.push({ name, ...details });
  console.log("PASS", name, JSON.stringify(details));
};
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: join(temporary, "site"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "sidebar-order-fixture",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (original && id === resolve("apps/desktop/src/components/SessionList.tsx"))
            return original;
        },
      },
    ],
  });
  server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      const file = resolve(temporary, "site", pathname === "/" ? "index.html" : "." + pathname);
      if (!file.startsWith(join(temporary, "site") + "/")) throw Error("outside fixture");
      response.setHeader(
        "Content-Type",
        { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
          "application/octet-stream",
      );
      response.end(await readFile(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1100, height: 1000 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => evidence.errors.push(error.message));
  const seed = {
    projects: ["lumo", "other", "computer/qa/project"],
    pinnedProjects: ["pinned"],
    pinnedChats: ["pinned-chat"],
    recentChats: ["recent"],
    "workspace:lumo": [
      "history-a",
      "history-b",
      "history-c",
      "run-a",
      "run-b",
      "run-c",
      "history-d",
    ],
    "workspace:other": ["other-idle", "other-run"],
    "workspace:computer/qa/project": ["computer/qa/idle", "computer/qa/run"],
  };
  await page.addInitScript((orders) => {
    if (!localStorage.getItem("lumo.sidebar-order.v1"))
      localStorage.setItem("lumo.sidebar-order.v1", JSON.stringify(orders));
  }, seed);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => !!window.__qa);
  const rows = (project) => page.locator(`.project-chats [data-sort-scope="workspace:${project}"]`);
  const readOrder = (project) =>
    rows(project).evaluateAll((elements) => elements.map((element) => element.dataset.sortId));
  const waitOrder = async (project, expected) => {
    await page.waitForFunction(
      ({ project, expected }) => {
        const actual = [
          ...document.querySelectorAll(`.project-chats [data-sort-scope="workspace:${project}"]`),
        ].map((element) => element.dataset.sortId);
        return JSON.stringify(actual) === JSON.stringify(expected);
      },
      { project, expected },
      { timeout: 5000 },
    );
  };
  const status = (changes) => page.evaluate((changes) => window.__qa.status(changes), changes);
  const capture = async (name) => {
    await page.locator("aside").screenshot({ path: join(output, name + ".png") });
    evidence.screenshots.push(name + ".png");
  };
  await waitOrder("lumo", seed["workspace:lumo"].slice(0, 5));
  pass("空闲会话沿用已有手动顺序，固定和定时会话不混入项目列表");
  await status({ "run-a": "thinking", "run-b": "approval", "run-c": "thinking" });
  if (baseline) {
    const actual = await readOrder("lumo");
    assert.deepEqual(actual, seed["workspace:lumo"].slice(0, 5));
    await capture("baseline-running-below-history");
    evidence.reproduction = {
      expectedFirst: ["run-a", "run-b", "run-c"],
      actualFirst: actual.slice(0, 3),
      hiddenRunningSession: "run-c",
    };
    console.log("REPRODUCED", JSON.stringify(evidence.reproduction));
  } else {
    const promoted = ["run-a", "run-b", "run-c", "history-a", "history-b"];
    await waitOrder("lumo", promoted);
    await capture("running-first");
    const selected = await page.locator(".chat-open[aria-current=page] .chat-name").textContent();
    assert.equal(selected, "历史任务二");
    pass("旧手动顺序下，三个执行或待审批任务移到前面，原先被折叠的执行任务进入首屏");
    await status({ "run-a": "completed", "run-b": "completed", "run-c": "completed" });
    await waitOrder("lumo", promoted);
    await capture("completed-still-first");
    await page.evaluate(() => window.__qa.save());
    await page.reload();
    await page.waitForFunction(() => !!window.__qa);
    await waitOrder("lumo", promoted);
    pass("三个任务完成并重新加载后，保留调整后的顺序和原选中会话");

    await status({ "run-a": "thinking", "run-b": "thinking" });
    await status({ "run-a": "completed" });
    const overlapping = ["run-b", "run-a", "run-c", "history-a", "history-b"];
    await waitOrder("lumo", overlapping);
    await status({ "run-b": "completed" });
    await waitOrder("lumo", overlapping);
    pass("并行任务先完成一项时，仍在执行的任务保持最前，全部结束后不回退");

    await status({ "history-c": "thinking" });
    await waitOrder("lumo", ["history-c", "run-b", "run-a", "run-c", "history-a"]);
    await status({ "history-c": "cancelled" });
    await waitOrder("lumo", ["history-c", "run-b", "run-a", "run-c", "history-a"]);
    await rows("lumo").first().locator(".chat-open").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await waitOrder("lumo", ["run-b", "history-c", "run-a", "run-c", "history-a"]);
    pass("旧会话再次执行后前移；任务结束后仍可手动调整空闲会话顺序");

    await status({ "run-c": "thinking" });
    await waitOrder("lumo", ["run-c", "run-b", "history-c", "run-a", "history-a"]);
    await rows("lumo").first().locator(".chat-open").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await waitOrder("lumo", ["run-c", "run-b", "history-c", "run-a", "history-a"]);
    await status({ "run-c": "error" });
    await waitOrder("lumo", ["run-c", "run-b", "history-c", "run-a", "history-a"]);
    pass("执行中的任务不会被手动顺序压到空闲任务后面，错误结束后仍保留位置");

    await status({ "other-run": "thinking", "computer/qa/run": "thinking" });
    await waitOrder("other", ["other-run", "other-idle"]);
    await waitOrder("computer/qa/project", ["computer/qa/run", "computer/qa/idle"]);
    await status({ "other-run": "completed", "computer/qa/run": "completed" });
    await waitOrder("other", ["other-run", "other-idle"]);
    await waitOrder("computer/qa/project", ["computer/qa/run", "computer/qa/idle"]);
    pass("不同项目与远程电脑的命名空间分别保存会话顺序");

    await page.evaluate(() => window.__qa.remount());
    await waitOrder("lumo", ["run-c", "run-b", "history-c", "run-a", "history-a"]);
    await page.evaluate(() => window.__qa.save());
    await page.reload();
    await waitOrder("lumo", ["run-c", "run-b", "history-c", "run-a", "history-a"]);
    const orders = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("lumo.sidebar-order.v1")),
    );
    assert.deepEqual(orders.pinnedChats, seed.pinnedChats);
    assert.deepEqual(orders.recentChats, seed.recentChats);
    assert.deepEqual(orders.pinnedProjects, seed.pinnedProjects);
    assert.equal(await page.locator('[data-sort-id="archived"]').count(), 0);
    assert.equal(await page.locator('[data-sort-id="scheduled"]').count(), 0);
    await page.getByRole("button", { name: "Lumo", exact: true }).click();
    assert.equal(await rows("lumo").count(), 0);
    await page.getByRole("button", { name: "Lumo", exact: true }).click();
    await waitOrder("lumo", ["run-c", "run-b", "history-c", "run-a", "history-a"]);
    pass("组件重建、页面重载及折叠展开后顺序保持，固定分组和归档过滤保留");
    assert.deepEqual(evidence.errors, []);
    evidence.passed = true;
  }
} catch (error) {
  evidence.error = String(error);
  throw error;
} finally {
  await browser?.close();
  if (server) await new Promise((done) => server.close(done));
  await writeFile(join(output, "result.json"), JSON.stringify(evidence, null, 2));
  await rm(temporary, { recursive: true, force: true });
}
