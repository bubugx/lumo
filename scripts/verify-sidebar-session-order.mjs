import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";

// Real SessionList, navigation selector, store and styles with isolated task data.
const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const baseline = process.argv.includes("--baseline");
const scrollOnly = process.argv.includes("--scroll-only");
const output = resolve(option("--output", "work/deploy/sidebar-session-order"));
const temporaryRoot = option("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, "sidebar-session-order-"));
const baselineFile = scrollOnly
  ? "apps/desktop/src/styles.less"
  : "apps/desktop/src/components/SessionList.tsx";
const original = baseline
  ? execFileSync("git", ["show", `HEAD:${baselineFile}`], { encoding: "utf8" })
  : undefined;
const source = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SessionList} from './components/SessionList';
import {Conversation} from './components/Conversation';
import {createNavigationSelector} from './lib/navigation-sessions';
import {handleEvent,useHub} from './lib/store';
import {initial} from './lib/hub-defaults';
import './styles.less';import './theme.less';
const make=(id,name,workspaceId='lumo',extra={})=>({id,name,workspaceId,created:1,mode:'single',agentId:'codex',status:'idle',messages:[],profileId:'',nativeIds:{},roleIds:[],...extra});
const workspaces=[{id:'pinned',name:'固定项目',path:'/qa/pinned',pinnedAt:1},{id:'lumo',name:'Lumo',path:'/qa/lumo'},{id:'other',name:'另一项目',path:'/qa/other'},{id:'computer/qa/project',name:'远程项目',path:''}];
const sessions=[make('history-a','历史任务一'),make('history-b','历史任务二'),make('history-c','历史任务三'),make('run-a','自动化任务闭环方案设计'),make('run-b','接入 Skydive 电脑操作插件 · 分支'),make('run-c','优化执行任务提示的单行显示'),make('history-d','历史任务四'),make('pinned-chat','固定会话','lumo',{pinnedAt:1}),make('archived','已归档会话','lumo',{archivedAt:1}),make('scheduled','定时后台任务','lumo',{scheduleId:'schedule'}),make('other-idle','另一项目历史','other'),make('other-run','另一项目执行任务','other'),make('recent','无项目会话',''),make('computer/qa/idle','远程历史任务','computer/qa/project'),make('computer/qa/run','远程执行任务','computer/qa/project')];
let saved;try{saved=JSON.parse(localStorage.getItem('lumo-preview'))}catch{}
useHub.setState({...initial,...saved,workspaces:saved?.workspaces||workspaces,sessions:saved?.sessions||sessions,activeSession:'history-b',ready:true,detections:[{id:'codex',installed:true}]});
const navigation=createNavigationSelector();
window.__qa={hub:useHub,status(changes){const hub=useHub.getState();hub.update({sessions:hub.sessions.map(session=>changes[session.id]?{...session,status:changes[session.id]}:session)});},finish(id,time,finishedAt,status='completed'){const hub=useHub.getState();hub.update({sessions:hub.sessions.map(session=>session.id===id?{...session,status,messages:[{id:id+'-'+finishedAt,role:'assistant',time,finishedAt,status,blocks:[]}]}:session)});},save:()=>useHub.getState().save()};
window.__qa.agent = ({ sessionId, runId }) => new Promise((resolve, reject) => {
  window.__qa.finishSend = (fail) => {
    delete window.__qa.finishSend;
    if (fail) {
      reject(Error('验收用执行器启动失败'));
      return;
    }
    handleEvent({ sessionId, runId, kind: 'done', data: { status: 'completed' } });
    resolve();
  };
});
window.__qa.seedScroll = (group, index) => {
  const grouped = group === 'projects';
  const projects = grouped ? Array.from({ length: 18 }, (_, i) => ({
    id: 'project-' + i, name: '验收项目 ' + i, path: '/qa/project-' + i,
  })) : [];
  const histories = Array.from({ length: 90 }, (_, i) => make(
    'scroll-' + i, '验收会话 ' + i, grouped ? 'project-' + Math.floor(i / 5) : '',
    { directory: '/qa', created: 90 - i },
  ));
  useHub.setState({
    workspaces: projects, sessions: histories, activeSession: 'scroll-' + index,
    activeWorkspace: histories[index].workspaceId,
  });
  window.__qa.remount();
};
function Fixture(){const state=useHub();const [version,remount]=useState(0);window.__qa.remount=()=>remount(value=>value+1);return <div style={{display:'flex',height:'100vh',background:'var(--bg)'}}><aside className='sidebar' style={{width:340,flex:'0 0 340px',position:'relative',padding:12,overflowY:${scrollOnly}?undefined:'auto'}}><SessionList key={version} sessions={navigation(state)} workspaces={state.workspaces} activeId={state.activeSession} onSelect={id=>state.update({activeSession:id})} onAddProject={()=>{}}/></aside>{${scrollOnly}?<Conversation/>:<main style={{padding:32}}><h1>项目内会话排序验收</h1><p>原始组件与状态投影；执行状态使用隔离数据。</p></main>}</div>}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
let server, browser;
const evidence = { passed: false, baseline, checks: [], screenshots: [], errors: [] };
const pass = (name, details = {}) => {
  evidence.checks.push({ name, ...details });
  console.log("PASS", name, JSON.stringify(details));
};
acceptance: try {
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
          if (original && id === resolve(baselineFile)) return original;
          if (scrollOnly && id === resolve("apps/desktop/src/lib/bridge.ts"))
            return code.replace(
              "  if (desktop) {",
              '  if (command === "run_agent") return await (window as any).__qa.agent(args?.request);\n  if (desktop) {',
            );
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
  page.setDefaultTimeout(10000);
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
  if (scrollOnly) {
    const list = page.locator(".chat-list");
    const composer = page.locator(".composer .tiptap");
    const paint = () =>
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    for (const { group, index, fail, top } of [
      { group: "recent", index: 42 },
      { group: "projects", index: 65 },
      { group: "recent", index: 43, fail: true },
      { group: "recent", index: 44, top: true },
    ]) {
      const id = `scroll-${index}`;
      const projectId = `project-${Math.floor(index / 5)}`;
      await page.evaluate(({ group, index }) => window.__qa.seedScroll(group, index), {
        group,
        index,
      });
      if (group === "recent") await page.getByRole("button", { name: "展开最近会话" }).click();
      const scope = group === "recent" ? "recentChats" : `workspace:${projectId}`;
      const rows = list.locator(`[data-sort-scope="${scope}"]`);
      const row = rows.and(list.locator(`[data-sort-id="${id}"]`));
      await row.waitFor();
      await composer.fill("验证发送后的侧栏位置");
      const before = await row.evaluate((node, top) => {
        const list = node.closest(".chat-list");
        list.scrollTop = top
          ? 0
          : list.scrollTop +
            node.getBoundingClientRect().top -
            list.getBoundingClientRect().top -
            2;
        return list.scrollTop;
      }, top);
      await paint();
      assert(top ? before === 0 : before > 700);
      await composer.press("Enter");
      await page.waitForFunction(() => !!window.__qa.finishSend, undefined, { timeout: 10000 });
      await paint();
      const sending = await list.evaluate((node) => node.scrollTop);
      assert.equal(await rows.first().getAttribute("data-sort-id"), id);
      if (group === "projects")
        assert.equal(
          await list.locator('[data-sort-scope="projects"]').first().getAttribute("data-sort-id"),
          projectId,
        );
      assert.equal(await row.locator(".chat-open").getAttribute("aria-current"), "page");
      await page.evaluate((fail) => window.__qa.finishSend(fail), fail);
      const status = fail ? "error" : "completed";
      await page.waitForFunction(
        ({ id, status }) => {
          const { activeSession, sessions } = window.__qa.hub.getState();
          return (
            activeSession === id && sessions.find((session) => session.id === id)?.status === status
          );
        },
        { id, status },
        { timeout: 10000 },
      );
      await page.getByText("验证发送后的侧栏位置", { exact: true }).waitFor();
      if (fail) await page.getByText("验收用执行器启动失败", { exact: true }).first().waitFor();
      await paint();
      const completed = await list.evaluate((node) => node.scrollTop);
      assert(
        Math.abs(sending - before) <= 1,
        `${group} scrolled when sending: ${before} to ${sending}`,
      );
      assert(
        Math.abs(completed - before) <= 1,
        `${group} scrolled when completing: ${before} to ${completed}`,
      );
      pass("发送和结束后的侧栏滚动位置", { group, status, before, sending, completed });
    }
    await list.hover();
    await page.mouse.wheel(0, 250);
    await page.waitForFunction(() => document.querySelector(".chat-list").scrollTop > 0);
    pass("侧栏仍可用滚轮手动滚动");
    assert.deepEqual(evidence.errors, []);
    evidence.passed = true;
    break acceptance;
  }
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
    const selected = await rows("lumo")
      .locator(".chat-open[aria-current=page] .chat-name")
      .textContent();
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

    const recent = page.getByRole("region", { name: "最近会话" });
    const recentRows = recent.locator('[data-sort-scope="recentChats"]');
    const recentOrder = () =>
      recentRows.evaluateAll((elements) => elements.map((element) => element.dataset.sortId));
    const copies = page.locator('[data-sort-id="run-a"] .chat-open');
    const dots = copies.locator(".session-completed");
    const finishAt = await page.evaluate(() => {
      const { since } = JSON.parse(localStorage.getItem("lumo.sidebar-completions.v1"));
      window.__qa.finish("history-a", since - 20, since - 10);
      window.__qa.finish("recent", since + 100, since + 120);
      window.__qa.finish("run-a", since - 50, since + 200);
      window.__qa.finish("computer/qa/run", since + 50, since + 160);
      return since + 200;
    });
    assert.deepEqual((await recentOrder()).slice(0, 3), ["run-a", "computer/qa/run", "recent"]);
    assert.equal(await recentRows.count(), 10);
    assert.equal(await dots.count(), 2);
    assert.equal(await page.locator('[data-sort-id="history-a"] .session-completed').count(), 0);
    assert.equal(await copies.first().getAttribute("aria-description"), "执行完成，未查看");
    await copies.first().hover();
    const dotAppearance = () =>
      dots.first().evaluate((dot) => {
        const style = getComputedStyle(dot, "::after");
        const actions = dot.closest(".chat-item").querySelector(".session-row-actions");
        return {
          size: style.width,
          color: style.backgroundColor,
          separated: actions.getBoundingClientRect().right <= dot.getBoundingClientRect().left,
        };
      });
    assert.deepEqual(await dotAppearance(), {
      size: "6px",
      color: "rgb(40, 120, 72)",
      separated: true,
    });
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    assert.equal((await dotAppearance()).color, "rgb(109, 204, 138)");
    await page.evaluate(() => delete document.documentElement.dataset.theme);
    await recent.getByRole("button", { name: "展开最近会话" }).click();
    assert.ok((await recentRows.count()) > 10);
    await recent.getByRole("button", { name: "收起最近会话" }).click();
    pass("最近会话按完成时间纳入项目任务、本机和远程会话，并可展开较早的记录");

    await recent.locator('[data-sort-id="run-a"] .chat-open').click();
    assert.equal(await dots.count(), 0);
    await page.evaluate(() => window.__qa.save());
    await page.reload();
    await copies.first().waitFor();
    assert.equal(await dots.count(), 0);
    assert.equal(
      await recent.locator('[data-sort-id="computer/qa/run"] .session-completed').count(),
      1,
    );
    await status({ "run-a": "thinking" });
    assert.equal(await copies.locator(".session-loading").count(), 2);
    await page.evaluate((at) => window.__qa.finish("run-a", at + 100, at + 200), finishAt);
    assert.equal(await dots.count(), 2);
    await rows("lumo")
      .filter({ has: page.getByRole("button", { name: "自动化任务闭环方案设计", exact: true }) })
      .locator(".chat-open")
      .press("Enter");
    assert.equal(await dots.count(), 0);
    assert.equal(await page.locator('[data-sort-id="run-c"] .session-completed').count(), 0);
    pass("项目和最近共用完成绿点，点击或按 Enter 即清除，重载保留已读，再执行完成可重新提示");
    if (!baseline) {
      const errors = copies.locator(".session-error");
      await page.evaluate(
        (at) => window.__qa.finish("run-a", at + 300, at + 400, "error"),
        finishAt,
      );
      await errors.first().waitFor();
      assert.equal(await errors.count(), 2);
      await page.evaluate(() => window.__qa.hub.getState().markSessionViewed("run-a"));
      await errors.first().waitFor({ state: "hidden" });
      assert.equal(await errors.count(), 0);
      pass("收到会话已查看记录后，项目和最近列表同时清除本轮异常红点");
    }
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
