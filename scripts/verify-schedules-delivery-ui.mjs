import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const out = resolve("work/deploy/schedules-table-2026-11-15/ui");
await mkdir(out, { recursive: true });
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{SchedulesPage}from'./components/Schedules';import{SessionList}from'./components/SessionList';import{createNavigationSelector}from'./lib/navigation-sessions';import{useHub}from'./lib/store';import'./styles.less';import'./theme.less';
const now=Date.now();const reply=(text,id,status='completed')=>({id,role:'assistant',name:'Codex',agentId:'codex',blocks:[{id:id+'-text',type:'text',text}],time:now-5000,finishedAt:status==='completed'?now-1000:undefined,status,runId:id});
const personal={id:'personal',name:'个人工作会话',workspaceId:'project',agentId:'codex',profileId:'',mode:'single',roleIds:[],messages:[],status:'idle',created:now,nativeIds:{}};
const task={id:'daily',name:'每天检查任务执行',prompt:'整理工作日报，按重点汇总，交付 Markdown 报告。',agentId:'codex',profileId:'',workspaceId:'project',permissionMode:'full',frequency:'daily',time:'10:00',intervalMinutes:60,nextRun:now+86400000,enabled:true,runs:[
{id:'done',sessionId:'background-done',started:now-3600000,status:'completed',permissionMode:'full',result:{text:'已完成今日工作日报。\\n\\n- 汇总产品需求与验收结果。\\n- 排查并修复执行问题，形成可追踪的交付记录。\\n- 产出完整报告，可点击下方文件预览。',finishedAt:now-3500000,files:[{path:'report.md',name:'report.md',extension:'MD'}]}},
{id:'running',sessionId:'background-running',started:now-120000,status:'thinking',permissionMode:'auto'},
{id:'unknown',sessionId:'background-unknown',started:now-86400000,status:'idle',permissionMode:'ask',dispatchState:'unknown',detail:'启动结果待核对；不会自动重发，请查看执行详情。',resolution:{source:'command',id:'host-receipt-evidence-123456789',state:'pending',revision:4}},
{id:'error',sessionId:'gone',started:now-172800000,status:'error',detail:'模型连接失败，请检查配置后重新运行。'},
{id:'approval',sessionId:'background-approval',started:now-260000000,status:'approval',permissionMode:'ask'}]};
const bg=(id,status,messages=[])=>({...personal,id,scheduleId:'daily',name:'定时执行 '+id,status,messages});
const sessions=[personal,bg('background-done','completed',[reply(task.runs[0].result.text,'done')]),bg('background-running','thinking',[reply('正在整理资料…','active','thinking')]),bg('background-unknown','idle'),bg('background-approval','approval',[{...reply('需要批准','ask','approval'),approval:{id:'approval-id',title:'需要允许写入报告',input:{},question:false}}])];
const fresh={sessions,schedules:[task,{...task,id:'runner',name:'后台执行验收',runs:[]}],workspaces:[{id:'project',name:'演示项目',path:'/fixture'}],activeSession:'personal',activeWorkspace:'project',page:'schedules'};
let saved;try{saved=JSON.parse(localStorage.getItem('schedule-ui-fixture'))}catch{}
useHub.setState({...fresh,...saved,save:async()=>{const s=useHub.getState();localStorage.setItem('schedule-ui-fixture',JSON.stringify({sessions:s.sessions,schedules:s.schedules,activeSession:s.activeSession,activeWorkspace:s.activeWorkspace,page:s.page}));},notify:()=>{},send:async(text,attachments,{sessionId})=>{const s=useHub.getState();s.update({sessions:s.sessions.map(t=>t.id===sessionId?{...t,status:'thinking'}:t)});await new Promise(r=>setTimeout(r,120));useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===sessionId?{...t,status:'completed',messages:[{id:'prompt',role:'user',name:'你',time:now,blocks:[{id:'request',type:'text',text}]},{...reply('后台执行已完成：[报告](report.md)','real-dispatch'),fileChanges:[{path:'report.md',status:'A'}]}]}:t)});},stop:async(id)=>{useHub.getState().update({sessions:useHub.getState().sessions.map(t=>t.id===id?{...t,status:'cancelled',messages:t.messages.map(m=>({...m,status:'cancelled',finishedAt:Date.now()}))}:t)});},approve:async(message)=>{useHub.getState().update({sessions:useHub.getState().sessions.map(t=>({...t,status:t.id==='background-approval'?'completed':t.status,messages:t.messages.map(m=>m.id===message.id?{...m,approval:undefined,status:'completed',finishedAt:Date.now()}:m)}))});}});
window.__qa={hub:useHub};const selectNavigation=createNavigationSelector();function App(){const s=useHub();return <div style={{display:'flex',height:'100vh',width:'100%'}}><aside className='qa-sidebar' style={{flex:'0 0 240px',borderRight:'1px solid var(--border)',padding:16}}><SessionList sessions={selectNavigation(s)} workspaces={s.workspaces} activeId={s.activeSession} onSelect={id=>s.update({activeSession:id,page:'workbench'})} onAddProject={()=>{}}/></aside><SchedulesPage/></div>};createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: out, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "schedules-qa",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "if (desktop) {",
            'if(command === "read_preview_file" && args?.path === "report.md") return "# 文件预览验收\\n这是定时任务交付的报告正文。" as T;\n  if (desktop) {',
          );
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = join(out, pathname === "/" ? "index.html" : pathname);
    if (!file.startsWith(out + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
        "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1100 } }),
  errors = [],
  checks = [],
  measurements = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("heading", { name: "定时任务", exact: true }).waitFor();
  const card = page.locator(".schedule-card").first();
  await card.locator(".schedule-runs-table").waitFor();
  assert.deepEqual(await card.locator("th").allTextContents(), [
    "执行时间",
    "状态",
    "执行环境",
    "执行权限",
    "耗时",
    "交付结果",
    "操作",
  ]);
  assert.equal(await card.locator("tbody tr").count(), 5);
  assert.equal(await page.locator(".chat-open").count(), 1);
  assert.equal(await page.getByRole("button", { name: "查看会话", exact: true }).count(), 0);
  assert.equal(await card.getByText("已完成今日工作日报。", { exact: false }).count(), 0);
  assert.equal(await card.getByRole("button", { name: "report.md", exact: true }).count(), 0);
  checks.push("表格不显示交付正文和文件名；7 列展示运行状态、时间、执行环境、权限、耗时和交付入口");
  const before = await page.evaluate(() => ({
    active: window.__qa.hub.getState().activeSession,
    page: window.__qa.hub.getState().page,
  }));
  await card
    .getByRole("button", { name: /的交付结果/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "report.md", exact: true }).click();
  await dialog.getByRole("heading", { name: "文件预览验收" }).waitFor();
  assert.match(await dialog.innerText(), /已完成今日工作日报/);
  assert.deepEqual(
    await page.evaluate(() => ({
      active: window.__qa.hub.getState().activeSession,
      page: window.__qa.hub.getState().page,
    })),
    before,
  );
  await page.screenshot({ path: join(out, "delivery-preview.png") });
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  checks.push("点击交付入口后仅在独立弹窗展示正文和文件，文件预览不切换或新增普通会话");
  const runner = page.locator(".schedule-card").nth(1);
  await runner.getByRole("button", { name: "立即运行 后台执行验收" }).click();
  await runner.locator(".schedule-runs-table").waitFor();
  await runner.getByRole("button", { name: /的交付结果/ }).waitFor();
  assert.equal(await page.locator(".chat-open").count(), 1);
  assert.deepEqual(
    await page.evaluate(() => ({
      active: window.__qa.hub.getState().activeSession,
      page: window.__qa.hub.getState().page,
    })),
    before,
  );
  await page.reload();
  await page.locator(".schedule-card").nth(1).locator(".schedule-runs-table").waitFor();
  await page
    .locator(".schedule-card")
    .nth(1)
    .getByRole("button", { name: /的交付结果/ })
    .waitFor();
  assert.match(
    await page.evaluate(
      () => window.__qa.hub.getState().schedules.find((t) => t.id === "runner").runs[0].result.text,
    ),
    /后台执行已完成/,
  );
  checks.push(
    "真实 runScheduledTask 路径派发到隔离执行上下文、保留当前会话和页面，完成结果保存并重开恢复",
  );
  await page.locator(".schedule-card").first().locator(".schedule-runs-table").waitFor();
  await card
    .getByRole("button", { name: /执行详情/ })
    .first()
    .click();
  await page.getByRole("dialog").getByText("已完成今日工作日报。", { exact: false }).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  for (const [width, theme] of [
    [1920, "light"],
    [1000, "light"],
    [620, "light"],
    [1000, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    if (width === 620)
      await page.locator(".qa-sidebar").evaluate((e) => (e.style.display = "none"));
    else await page.locator(".qa-sidebar").evaluate((e) => (e.style.display = ""));
    const values = await card.evaluate((e) => {
      const box = e.getBoundingClientRect(),
        region = e.querySelector(".schedule-table-scroll"),
        r = region.getBoundingClientRect(),
        table = e.querySelector("table").getBoundingClientRect(),
        title = e.querySelector(".schedule-title-copy").getBoundingClientRect(),
        actions = e.querySelector(".schedule-actions").getBoundingClientRect(),
        buttons = [...e.querySelectorAll(".schedule-actions button")].map((b) =>
          b.getBoundingClientRect(),
        );
      const toggle = e.querySelector(".schedule-history-toggle").getBoundingClientRect(),
        refresh = e.querySelector(".schedule-history-refresh").getBoundingClientRect();
      return {
        rowHeights: [...e.querySelectorAll("tbody tr")].map(
          (r) => r.getBoundingClientRect().height,
        ),
        columns: [...e.querySelectorAll("thead th")].map((th) => ({
          name: th.textContent,
          width: Math.round(th.getBoundingClientRect().width),
        })),
        historyCenterOffset: Math.abs(
          toggle.top + toggle.height / 2 - (refresh.top + refresh.height / 2),
        ),
        historyRightGap: box.right - refresh.right,
        tableGap: r.top - Math.max(toggle.bottom, refresh.bottom),
        captionPosition: getComputedStyle(e.querySelector("caption")).position,
        cardWidth: box.width,
        tableWidth: table.width,
        viewportWidth: r.width,
        localScroll: region.scrollWidth > region.clientWidth,
        documentOverflow: document.documentElement.scrollWidth > innerWidth,
        actionsGap: buttons[1].left - buttons[0].right,
        titleOverlaps:
          title.right > actions.left && title.top < actions.bottom && actions.top < title.bottom,
      };
    });
    assert(
      values.rowHeights.every((h) => h <= 80),
      JSON.stringify(values),
    );
    assert(
      values.columns.every((c) => c.width / values.tableWidth < 0.24),
      JSON.stringify(values),
    );
    assert(values.historyCenterOffset < 1, JSON.stringify(values));
    assert(values.tableGap >= 10 && values.tableGap <= 14, JSON.stringify(values));
    assert.equal(values.captionPosition, "absolute");
    assert.equal(values.documentOverflow, false, JSON.stringify(values));
    assert.equal(values.titleOverlaps, false, JSON.stringify(values));
    assert(values.actionsGap >= 8);
    assert(Math.abs(values.tableWidth - (values.viewportWidth - 2)) < 2 || values.localScroll);
    measurements.push({ width, theme, ...values });
    await page.screenshot({ path: join(out, "table-" + width + "-" + theme + ".png") });
  }
  await card.locator(".schedule-history-toggle").click();
  await card.locator(".schedule-table-scroll").waitFor({ state: "hidden" });
  assert(await card.locator(".schedule-history-refresh").isVisible());
  await card.locator(".schedule-history-toggle").click();
  await card.locator(".schedule-table-scroll").waitFor();
  checks.push("记录标题和重新核对按钮同一行两端对齐，表格紧接下方，收起后按钮仍可操作");
  checks.push("宽屏表格铺满；窄屏仅表格内部滚动、页面无横向溢出；标题与按钮保持间距；深色主题检查");
  await page.setViewportSize({ width: 1920, height: 1100 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await card
    .locator("tbody tr")
    .nth(4)
    .getByRole("button", { name: /执行详情/ })
    .click();
  await page.getByRole("dialog").getByText("需要允许写入报告", { exact: false }).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  const runningRow = card.locator("tbody tr").nth(1);
  await runningRow.getByRole("button", { name: /执行详情/ }).click();
  await page.getByRole("dialog").getByText("正在整理资料…", { exact: true }).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "停止执行", exact: true }).click();
  await page.getByRole("dialog").getByText("已停止", { exact: true }).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  checks.push("审批和停止入口在任务详情中可访问，运行时输出在详情持续呈现");
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    engine:
      "production SchedulesPage/SessionList/store/scheduler in Chromium; fixture Agent reply and file read only",
    checks,
    measurements,
    errors,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(out, "result.json"), JSON.stringify(report, null, 2));
  console.log("PASS", report);
} catch (e) {
  await page.screenshot({ path: join(out, "failure.png") });
  await writeFile(
    join(out, "failure.json"),
    JSON.stringify(
      { error: String(e), errors, checks, body: await page.locator("body").innerText() },
      null,
      2,
    ),
  );
  throw e;
} finally {
  await browser.close();
  server.close();
}
