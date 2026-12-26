import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const out = resolve(
  process.env.LUMO_SCHEDULES_DELIVERY_QA_OUTPUT || "work/deploy/schedules-table-2026-11-15/ui",
);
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
  const planName = "每天检查任务执行";
  const plan = page.getByRole("dialog", { name: planName, exact: true });
  const run = page.getByRole("dialog", { name: planName + " · 执行详情", exact: true });
  const records = plan.getByRole("list", { name: planName + "执行记录" }).getByRole("listitem");
  const close = (dialog) => dialog.getByRole("button", { name: "关闭", exact: true }).click();
  const location = () =>
    page.evaluate(() => ({
      active: window.__qa.hub.getState().activeSession,
      page: window.__qa.hub.getState().page,
    }));
  const before = await location();
  const chats = page.locator(".chat-open");
  const initialChats = await chats.allTextContents();
  assert.equal(await card.locator(".schedule-run-count").textContent(), "5");
  assert.equal(await card.getByText("已完成今日工作日报。", { exact: false }).count(), 0);
  assert(initialChats.length && initialChats.every((name) => name.includes("个人工作会话")));
  await card.getByRole("button", { name: `查看 ${planName} 详情` }).click();
  await records.first().waitFor();
  assert.deepEqual(await records.locator(".schedule-run-status").allTextContents(), [
    "已完成",
    "执行中",
    "派发待核对",
    "失败",
    "等待批准",
  ]);
  assert.equal(await records.first().locator(".schedule-run-context > span").count(), 4);
  assert.match(
    await records.first().locator(".schedule-run-preview").innerText(),
    /已完成今日工作日报/,
  );
  assert.equal(
    await records.first().getByRole("button", { name: "report.md", exact: true }).count(),
    0,
  );
  checks.push("计划卡仅展示次数，详情列表区分已完成、执行中、派发待核对、失败和审批");

  await records
    .first()
    .getByRole("button", { name: /的交付结果/ })
    .click();
  await run.getByRole("button", { name: "report.md", exact: true }).click();
  await run.getByRole("heading", { name: "文件预览验收", exact: true }).waitFor();
  assert.match(await run.innerText(), /已完成今日工作日报/);
  assert.deepEqual(await location(), before);
  await page.screenshot({ path: join(out, "delivery-preview.png") });
  await close(run);
  checks.push("交付弹窗可读取正文和文件，预览不会切换或新增普通会话");

  for (const [width, theme] of [
    [1920, "light"],
    [1000, "light"],
    [620, "light"],
    [1000, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    const values = await plan.evaluate((dialog) => {
      const box = dialog.getBoundingClientRect();
      const rows = [...dialog.querySelectorAll(".schedule-run-row")];
      return {
        dialogWidth: box.width,
        dialogWithinViewport: box.left >= 0 && box.right <= innerWidth,
        documentOverflow: document.documentElement.scrollWidth > innerWidth,
        rowsWithinDialog: rows.every((row) => {
          const record = row.getBoundingClientRect();
          const actions = row.querySelector(".schedule-run-actions").getBoundingClientRect();
          return record.left >= box.left && actions.right <= box.right;
        }),
      };
    });
    assert(
      values.dialogWithinViewport && !values.documentOverflow && values.rowsWithinDialog,
      JSON.stringify(values),
    );
    assert(await plan.getByRole("button", { name: "重新核对执行记录" }).isVisible());
    measurements.push({ width, theme, ...values });
    await page.screenshot({ path: join(out, "records-" + width + "-" + theme + ".png") });
  }
  checks.push("不同窗口宽度和主题下运行记录与核对按钮保持在弹窗内");

  await records
    .nth(4)
    .getByRole("button", { name: /执行详情/ })
    .click();
  await run.getByText("需要允许写入报告", { exact: false }).waitFor();
  await close(run);
  await records
    .nth(1)
    .getByRole("button", { name: /执行详情/ })
    .click();
  await run.getByText("正在整理资料…", { exact: true }).waitFor();
  await run.getByRole("button", { name: "停止执行", exact: true }).click();
  await run.getByText("已停止", { exact: true }).waitFor();
  await close(run);
  await close(plan);
  checks.push("运行详情显示审批信息与流式输出，停止后显示终态");

  const runnerName = "后台执行验收";
  const runner = page.locator(".schedule-card").nth(1);
  const runnerPlan = page.getByRole("dialog", { name: runnerName, exact: true });
  const openRunner = () => runner.getByRole("button", { name: `查看 ${runnerName} 详情` }).click();
  await runner.getByRole("button", { name: `立即运行 ${runnerName}` }).click();
  await openRunner();
  await runnerPlan.getByRole("button", { name: /的交付结果/ }).waitFor();
  assert.deepEqual(await chats.allTextContents(), initialChats);
  assert.deepEqual(await location(), before);
  await page.reload();
  await openRunner();
  await runnerPlan.getByRole("button", { name: /的交付结果/ }).waitFor();
  assert.match(
    await page.evaluate(
      () => window.__qa.hub.getState().schedules.find((t) => t.id === "runner").runs[0].result.text,
    ),
    /后台执行已完成/,
  );
  checks.push("手动运行派发到独立执行上下文，交付保存后重载仍可查看");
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
