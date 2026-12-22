// Render the production component with deterministic read fixtures. Real native
// execution and mobile transport are checked by verify-task-center.mjs.
import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve(process.env.LUMO_QA_OUTPUT || "work/qa/task-center"),
  dist = join(output, "desktop-visual");
await mkdir(output, { recursive: true });
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{TaskInboxPage}from'./components/TaskInbox';import{SchedulesPage}from'./components/Schedules';import{taskInbox,useTaskInbox}from'./lib/task-inbox';import{useHub}from'./lib/store';import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const now=Date.now(),base={revision:1,state:'pending',title:'修复移动端断线后的重连提示',instruction:'修复移动端断线后连接状态未及时更新的问题。请先复现，再调整重连反馈，并验证断线、恢复与重复重连的表现。',note:'只调整连接反馈，保留现有会话行为。',workspaceId:'project',agentId:'codex',profileId:'',permissionMode:'ask',parameters:{},projectRequired:true,requiredParameters:[],createdAt:now,updatedAt:now};
const items=[{...base,id:'visual-1',source:{kind:'schedule',id:'daily-check',name:'移动端体验巡检',eventId:'check-1',evidence:'断开网络后，连接状态仍显示已连接；恢复网络时缺少明确的重连反馈。'}},{...base,id:'visual-2',title:'整理本周迭代的发布说明',instruction:'根据本周已合并的变更，整理面向用户的发布说明。',projectRequired:false,source:{kind:'channel',id:'external',name:'产品协作',eventId:'message-1',evidence:'来自已授权聊天渠道的发布说明整理请求。'}}];
const page={items,total:items.length,counts:{pending:2,started:0,dismissed:0}};window.__qaInboxReads=0;taskInbox.listAll=async()=>{window.__qaInboxReads++;return page;};taskInbox.get=async id=>items.find(i=>i.id===id);useTaskInbox.setState({page,error:''});useHub.getState().update({page:'inbox',agents:[{id:'codex',name:'Codex',command:'codex',args:[],env:{},protocol:'codex',description:'',color:'#777'}],detections:[{id:'codex',installed:true}],workspaces:[{id:'project',name:'Lumo',path:'/fixture'}],profiles:[],sessions:[],schedules:[]});window.__qaOpenSchedules=()=>useHub.getState().update({page:'schedules'});function App(){const page=useHub(s=>s.page);return <div style={{height:'100vh',display:'flex'}}>{page==='schedules'?<SchedulesPage/>:<TaskInboxPage/>}</div>};createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: dist, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "inbox-visual-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    let file = resolve(dist, "." + new URL(req.url, "http://local").pathname);
    if (file === dist) file = join(dist, "index.html");
    if (!file.startsWith(dist + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" }[extname(file)] ||
        "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1380, height: 900 } }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const filters = page.getByRole("button", { name: "任务筛选", exact: true });
  await filters.click();
  const filterPanel = page.locator(".inbox-filter-popover");
  const search = filterPanel.getByRole("searchbox", { name: "搜索任务", exact: true });
  const cards = page.locator(".inbox-task-card");
  await filterPanel.getByRole("combobox", { name: "筛选来源", exact: true }).waitFor();
  await search.fill("发布说明");
  await page.waitForFunction(() => document.querySelectorAll(".inbox-task-card").length === 1);
  assert.match(await cards.first().innerText(), /发布说明/);
  await filterPanel.screenshot({ path: join(output, "desktop-search-focused.png") });
  await filterPanel.getByRole("button", { name: "清除筛选", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".inbox-task-card").length === 2);
  await page.keyboard.press("Escape");
  const refresh = page.getByRole("button", { name: "刷新任务列表", exact: true });
  const refreshBox = await refresh.boundingBox();
  const filterBox = await filters.boundingBox();
  assert(filterBox.x < refreshBox.x && refreshBox.width <= 32);
  const priorReads = await page.evaluate(() => window.__qaInboxReads);
  await refresh.click();
  await page.waitForFunction((previous) => window.__qaInboxReads > previous, priorReads);
  assert.equal(await page.getByRole("button", { name: "刷新列表", exact: true }).count(), 0);
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await filters.click();
  await search.focus();
  assert(await search.evaluate((node) => node === document.activeElement));
  await filterPanel.screenshot({ path: join(output, "desktop-search-focused-dark.png") });
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "查看任务：修复移动端断线后的重连提示", exact: true })
    .click();
  await page.getByRole("button", { name: "开始执行", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("textbox", { name: "补充说明", exact: true }).innerText(),
    "只调整连接反馈，保留现有会话行为。",
  );
  await page.screenshot({ path: join(output, "desktop-inbox-dark.png") });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.screenshot({ path: join(output, "desktop-inbox.png") });
  await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  const board = page.locator(".inbox-workbench-main");
  const beforeModal = await board.boundingBox();
  await page.getByRole("button", { name: "接入与测试", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "接入与测试", exact: true });
  await dialog.waitFor();
  assert.deepEqual(await board.boundingBox(), beforeModal);
  assert.equal(await dialog.getByRole("tab").count(), 4);
  assert.equal(await dialog.getByRole("tabpanel").count(), 1);
  await dialog
    .getByRole("textbox", { name: "检查计划名称", exact: true })
    .fill("切换后保留的检查计划");
  await dialog
    .getByRole("textbox", { name: "检查指令", exact: true })
    .fill("只检查并保留这段草稿。");
  await dialog.getByRole("combobox", { name: "接入项目", exact: true }).click();
  await page.getByRole("option", { name: "Lumo", exact: true }).click();
  await page.screenshot({ path: join(output, "desktop-integration-schedule.png") });
  await dialog.getByRole("tab", { name: "定时检查", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await dialog.getByRole("heading", { name: "外部 MCP / HTTP", exact: true }).waitFor();
  assert.equal(await dialog.getByRole("combobox", { name: "检查执行器", exact: true }).count(), 0);
  assert.match(
    await dialog.getByRole("combobox", { name: "接入项目", exact: true }).innerText(),
    /Lumo/,
  );
  await page.screenshot({ path: join(output, "desktop-integration.png") });
  await page.getByText("查看 HTTP 请求示例", { exact: true }).click();
  assert.match(await page.locator(".inbox-sources").innerText(), /Authorization: Bearer/);
  await dialog.getByRole("tab", { name: "聊天渠道", exact: true }).click();
  await dialog.getByRole("button", { name: "配置并测试聊天渠道", exact: true }).waitFor();
  assert.equal(await dialog.getByRole("combobox", { name: "接入项目", exact: true }).count(), 0);
  await page.screenshot({ path: join(output, "desktop-integration-chat.png") });
  await dialog.getByRole("tab", { name: "聊天渠道", exact: true }).press("End");
  await dialog.getByRole("heading", { name: "插件接入", exact: true }).waitFor();
  await page.getByText("查看插件调用示例", { exact: true }).click();
  assert.match(await page.locator(".inbox-sources").innerText(), /lumo.invoke\('tasks.propose'/);
  await page.screenshot({ path: join(output, "desktop-integration-plugin.png") });
  await dialog.getByRole("tab", { name: "插件接入", exact: true }).press("Home");
  assert.equal(
    await dialog.getByRole("textbox", { name: "检查计划名称", exact: true }).inputValue(),
    "切换后保留的检查计划",
  );
  assert.equal(
    await dialog.getByRole("textbox", { name: "检查指令", exact: true }).inputValue(),
    "只检查并保留这段草稿。",
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(
    await page
      .getByRole("button", { name: "接入与测试", exact: true })
      .evaluate((node) => node === document.activeElement),
  );
  await page.getByRole("button", { name: "接入与测试", exact: true }).click();
  assert.equal(
    await dialog.getByRole("textbox", { name: "检查计划名称", exact: true }).inputValue(),
    "切换后保留的检查计划",
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.evaluate(() => window.__qaOpenSchedules());
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  assert(
    !(await page.getByRole("combobox", { name: "定时任务输出目标", exact: true }).isVisible()),
  );
  await page.locator(".schedule-advanced > summary").click();
  await page.getByRole("combobox", { name: "定时任务输出目标", exact: true }).click();
  await page.getByRole("option", { name: "任务收件箱 · 确认后实施", exact: true }).click();
  await page
    .getByRole("combobox", { name: "定时任务输出目标", exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, "desktop-schedule-output.png") });
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "接入说明", exact: true }).click();
  await dialog.waitFor();
  await dialog.getByRole("heading", { name: "定时检查", exact: true }).waitFor();
  await page.setViewportSize({ width: 900, height: 720 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: join(output, "desktop-integration-narrow.png") });
  assert.deepEqual(errors, []);
  console.log(
    "PASS desktop production component: detail, shared controls, themes, integration guide",
  );
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
