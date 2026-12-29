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
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{TaskInboxPage}from'./components/TaskInbox';import{SchedulesPage}from'./components/Schedules';import{taskInbox,useTaskInbox}from'./lib/task-inbox';import{useHub}from'./lib/store';import{controlMcp}from'./lib/control-mcp';
import{AGENTS}from'./lib/hub-defaults';
window.__externalReads=0;
let externalOn=false;
const externalResource='http://127.0.0.1:38073/mcp', clients=[], pending=[], grants=[];
const controlProjects=[
  {id:'project',name:'Lumo',root:'/fixture'},
  {id:'release-review',name:'交付验收',root:'/fixture/review'},
  {id:'internal',name:'内部工具与自动化维护项目',root:'/fixture/internal'}
];
controlMcp.status=async includeProjects=>{
  window.__externalReads++;
  return {resource:externalOn?externalResource:null,clients:[...clients],pending:[...pending],
    grants:[...grants],projects:includeProjects?controlProjects:null,availableScopes:[],audit:[]};
};
controlMcp.toggle=async enabled=>{externalOn=enabled;return enabled?externalResource:null;};
controlMcp.register=async (name,redirectUris)=>{
  const client={id:'release-client',name,redirectUris,createdAt:Date.now(),disabled:false};
  clients.push(client);
  return client;
};
window.__requestAccess=()=>{
  const client=clients[0];
  pending.push({id:'approval',clientId:client.id,clientName:client.name,redirectUri:client.redirectUris[0],
    resource:externalResource,scopes:['lumo:propose','lumo:task-record','lumo:files'],
    expiresAt:Date.now()+60000});
};
controlMcp.decide=async (id,allow,projectIds,scopes)=>{
  window.__accessDecision={id,allow,projectIds,scopes};
  const request=pending.shift();
  if(allow) grants.push({...request,id:'grant',scopes,
    projects:controlProjects.filter(project=>projectIds.includes(project.id)),expiresAt:Date.now()+60000});
};
controlMcp.revoke=async id=>{grants.find(grant=>grant.id===id).revokedAt=Date.now();};
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const now=Date.now(),base={revision:1,state:'pending',title:'修复移动端断线后的重连提示',instruction:'修复移动端断线后连接状态未及时更新的问题。请先复现，再调整重连反馈，并验证断线、恢复与重复重连的表现。',note:'只调整连接反馈，保留现有会话行为。',workspaceId:'project',agentId:'codex',profileId:'',permissionMode:'ask',parameters:{},projectRequired:true,requiredParameters:[],createdAt:now,updatedAt:now};
const items=[{...base,id:'visual-1',source:{kind:'schedule',id:'daily-check',name:'移动端体验巡检',eventId:'check-1',evidence:'断开网络后，连接状态仍显示已连接；恢复网络时缺少明确的重连反馈。'}},{...base,id:'visual-2',title:'整理本周迭代的发布说明',instruction:'根据本周已合并的变更，整理面向用户的发布说明。',projectRequired:false,source:{kind:'channel',id:'external',name:'产品协作',eventId:'message-1',evidence:'来自已授权聊天渠道的发布说明整理请求。'}}];
const page={items,total:items.length,counts:{pending:2,started:0,dismissed:0}};window.__qaInboxReads=0;window.__qaReadInbox=()=>{window.__qaInboxReads++;return page;};taskInbox.get=async id=>items.find(i=>i.id===id);useTaskInbox.setState({page,error:''});useHub.getState().update({page:'inbox',agents:AGENTS,detections:[{id:'codex',installed:true}],workspaces:[{id:'project',name:'Lumo',path:'/fixture'}],profiles:[],sessions:[],schedules:[]});window.__qaOpenSchedules=()=>useHub.getState().update({page:'schedules'});function App(){const page=useHub(s=>s.page);return <div style={{height:'100vh',display:'flex'}}>{page==='schedules'?<SchedulesPage/>:<TaskInboxPage/>}</div>};createRoot(document.getElementById('root')).render(<App/>);`;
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
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "  if (desktop) {",
            '  if (command === "task_inbox_list") return window.__qaReadInbox();\n  if (desktop) {',
          );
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
  const page = await browser.newPage({
      viewport: { width: 1380, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"],
    }),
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
  assert.equal(await dialog.getByRole("combobox", { name: "接入项目", exact: true }).count(), 0);
  const external = dialog.getByRole("region", { name: "外部任务接口", exact: true });
  await external.getByText("接口已关闭", { exact: true }).waitFor();
  const externalTab = dialog.getByRole("tab", { name: "外部 MCP / HTTP", exact: true });
  assert(await externalTab.evaluate((node) => node === document.activeElement));
  await externalTab.evaluate((node) => node.blur());
  await page.mouse.move(0, 0);
  await dialog.screenshot({ path: join(output, "desktop-external-task-settings.png") });

  const networkOptions = external.getByText("端口与 HTTPS 入口", { exact: true });
  await networkOptions.focus();
  await networkOptions.press("Enter");
  const port = external.getByRole("spinbutton", { name: "本机端口", exact: true });
  await port.fill("80");
  const enable = external.getByRole("button", { name: "开启接口", exact: true });
  assert(await enable.isDisabled());
  await port.fill("38073");
  await networkOptions.press("Enter");
  await port.waitFor({ state: "hidden" });

  await dialog.getByText("测试接口", { exact: true }).click();
  await dialog.getByRole("combobox", { name: "测试项目", exact: true }).click();
  await page.getByRole("option", { name: "Lumo", exact: true }).click();
  const sendTest = dialog.getByRole("button", { name: "发送测试任务", exact: true });
  assert(await sendTest.isDisabled());
  await dialog.getByText("测试接口", { exact: true }).click();

  await enable.click();
  await external.getByText("接口运行中", { exact: true }).waitFor();
  const httpAddress = "http://127.0.0.1:38073/v1/task-inbox/items";
  await external.getByText(httpAddress, { exact: true }).waitFor();
  await external.getByRole("button", { name: "复制 MCP 地址", exact: true }).click();
  await external.getByRole("button", { name: "复制 HTTP 提交地址", exact: true }).click();
  await page.waitForFunction(
    async (expected) => (await navigator.clipboard.readText()) === expected,
    httpAddress,
  );
  await dialog
    .getByRole("button", { name: "关闭提示", exact: true })
    .evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  await dialog.getByText("测试接口", { exact: true }).click();
  assert(await sendTest.isEnabled());
  await dialog.getByText("测试接口", { exact: true }).click();
  await page.mouse.move(0, 0);
  await dialog.screenshot({ path: join(output, "desktop-external-task-running.png") });

  const addClient = external.getByRole("button", { name: "添加客户端", exact: true });
  await addClient.click();
  const registration = external.getByRole("heading", { name: "添加外部客户端", exact: true });
  await registration.waitFor();
  assert.equal(await page.getByRole("dialog").count(), 1);
  await external.getByRole("button", { name: "取消", exact: true }).click();
  await registration.waitFor({ state: "hidden" });
  assert(await addClient.evaluate((node) => node === document.activeElement));
  await addClient.click();
  await external.getByRole("textbox", { name: "客户端名称", exact: true }).fill("发布脚本");
  await external
    .getByRole("textbox", { name: "OAuth 回调地址，每行一个", exact: true })
    .fill("http://127.0.0.1:39000/callback");
  await addClient.click();
  await external.getByText("release-client", { exact: true }).waitFor();
  await page.evaluate(() => window.__requestAccess());
  await external.getByRole("button", { name: "审核接入申请", exact: true }).click();
  const approve = external.getByRole("button", { name: "授权客户端", exact: true });
  assert(await approve.isDisabled());
  assert.equal(await external.getByRole("checkbox", { name: /项目文件/ }).count(), 0);
  await external.getByRole("checkbox", { name: /^提交任务/ }).check();
  assert(await approve.isDisabled());
  const projectPicker = external.getByRole("combobox", { name: "允许提交到哪些项目", exact: true });
  const projectOptions = page.getByRole("listbox", { name: "可授权的项目", exact: true });
  const removeProject = (name) =>
    external.getByRole("button", { name: `移除项目：${name}`, exact: true });
  await projectPicker.fill("无匹配项目");
  await page.getByRole("status").filter({ hasText: "没有匹配的项目" }).waitFor();
  assert(await approve.isDisabled());
  await projectPicker.fill("lumo");
  await projectPicker.press("ArrowDown");
  assert.equal(await projectOptions.getByRole("option").count(), 1);
  await projectPicker.press("Enter");
  await removeProject("Lumo").waitFor();
  await projectPicker.fill("release-review");
  await projectOptions.getByRole("option", { name: /交付验收/ }).click();
  await removeProject("交付验收").waitFor();
  await projectPicker.fill("内部");
  await projectOptions.getByRole("option", { name: /内部工具/ }).click();
  await removeProject("内部工具与自动化维护项目").click();
  await removeProject("内部工具与自动化维护项目").waitFor({ state: "hidden" });
  await projectPicker.fill("");
  await projectPicker.click();
  assert.equal(await projectOptions.getByRole("option", { selected: true }).count(), 2);
  await page.mouse.move(0, 0);
  await dialog.screenshot({
    path: join(output, "desktop-external-task-projects-open.png"),
    animations: "disabled",
  });
  await projectPicker.press("Escape");
  await projectOptions.waitFor({ state: "hidden" });
  assert.equal(await dialog.getAttribute("data-state"), "open");
  assert.equal(await projectPicker.inputValue(), "");
  assert(await approve.isEnabled());
  await page.mouse.move(0, 0);
  await dialog.screenshot({
    path: join(output, "desktop-external-task-approval.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 500, height: 820 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await projectPicker.click();
  assert(await projectOptions.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await projectPicker.press("Escape");
  await projectOptions.waitFor({ state: "hidden" });
  await page.mouse.move(0, 0);
  await dialog.screenshot({
    path: join(output, "desktop-external-task-projects-narrow.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1380, height: 900 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await approve.click();
  await external.getByText("已授权 · 提交任务", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__accessDecision), {
    id: "approval",
    allow: true,
    projectIds: ["project", "release-review"],
    scopes: ["lumo:propose"],
  });
  await external.getByRole("button", { name: "关闭接口", exact: true }).click();
  await external.getByText("接口已关闭", { exact: true }).waitFor();
  await external.getByText("已授权 · 提交任务", { exact: true }).waitFor();

  await page.setViewportSize({ width: 500, height: 820 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  const modalBody = dialog.locator(".modal-body");
  await modalBody.evaluate((node) => node.scrollTo({ top: 0 }));
  assert(await modalBody.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await page.mouse.move(0, 0);
  await dialog.screenshot({ path: join(output, "desktop-external-task-narrow-dark.png") });
  await page.setViewportSize({ width: 1380, height: 900 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));

  await external.getByRole("button", { name: "撤销授权", exact: true }).click();
  await page
    .getByRole("dialog", { name: "撤销客户端授权" })
    .getByRole("button", { name: "撤销授权", exact: true })
    .click();
  await external.getByText("已授权 · 提交任务", { exact: true }).waitFor({ state: "hidden" });

  await page.getByText("调用示例与参数", { exact: true }).click();
  assert.match(await page.locator(".inbox-sources").innerText(), /Authorization: Bearer/);
  const agentIds = dialog.locator(".external-task-agent-ids");
  for (const width of [1380, 500]) {
    await page.setViewportSize({ width, height: 900 });
    const tags = await agentIds
      .locator("dd")
      .evaluateAll((items) =>
        items.map((item) => ({ top: item.offsetTop, fits: item.scrollWidth <= item.clientWidth })),
      );
    const rows = new Set(tags.map((tag) => tag.top)).size;
    assert(rows > 1 && rows < tags.length, "Executor tags should share rows and wrap");
    assert(tags.every((tag) => tag.fits));
    assert(await modalBody.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    await agentIds.screenshot({ path: join(output, `desktop-executor-ids-${width}.png`) });
  }
  await page.setViewportSize({ width: 1380, height: 900 });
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
  await page.getByRole("option", { name: "任务收件箱", exact: true }).click();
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
