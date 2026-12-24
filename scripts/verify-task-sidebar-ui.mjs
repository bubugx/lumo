import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const output = resolve(process.env.LUMO_TASK_SIDEBAR_QA_OUTPUT || "work/qa/task-sidebar");
await mkdir(output, { recursive: true });
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{TaskInboxPage}from'./components/TaskInbox';import{useHub}from'./lib/store';
import{useTaskInbox,useTaskAutomation}from'./lib/task-inbox';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';import'./motion.less';
const now=Date.now(),settings={revision:0,enabled:false,concurrency:3,maxWaiting:6,rules:'',notificationChannelIds:[],columns:[],retentionDays:7};
const titles=['对比 feature/headless-win-web 的执行差异','【插件体系 2/3 · 快速开发】补齐会话展示','实现「原生短剧」剧集详情页加载','开发「企微加热」获客链接'];
const items=Array.from({length:10},(_,i)=>({id:'task-'+i,title:titles[i%4],instruction:'检查项目中的任务展示和操作。',note:'',workspaceId:'project-'+i%3,workspaceIds:['project-'+i%3],agentId:'codex',profileId:'',permissionMode:'ask',parameters:{},revision:1,state:'started',stage:['clarify','ready','running','review','done'][i%5],executionStatus:['clarify','ready','running','review','done'][i%5],executionLinked:true,sessionId:'session-'+i,runId:'run-'+i,source:{kind:'manual',id:'manual',name:'手动创建',eventId:'event-'+i},projectRequired:false,requiredParameters:[],createdAt:now-i,updatedAt:now-i}));
const page={items,total:items.length,counts:{pending:0,started:10,dismissed:0}};
window.taskSidebarQA={invoke:async(command,args={})=>{if(command==='task_automation_settings')return settings;if(command==='task_inbox_list')return page;if(command==='task_inbox_get')return items.find(i=>i.id===args.id);if(command==='notification_channels')return [];throw Error('Unexpected fixture command '+command);}};
useHub.setState({ready:true,page:'inbox',sessions:[],workspaces:[{id:'project-0',name:'liteapp-simulator-electron-long-project',path:'/fixture/one'},{id:'project-1',name:'finder-helper-content',path:'/fixture/two'},{id:'project-2',name:'liteapp-finder-creator-long-project',path:'/fixture/three'}],resources:[],plugins:[],detections:[{id:'codex',installed:true}],save:async()=>{}});
useTaskInbox.setState({page,error:''});useTaskAutomation.setState({settings,error:''});
createRoot(document.getElementById('root')).render(<div className='app-shell'><TaskInboxPage/></div>);
`;
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_TASK_SIDEBAR_QA_PORT || 1497),
    strictPort: true,
  },
  plugins: [
    {
      name: "task-sidebar-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
            .replace(
              "  if (desktop) {",
              "  if (window.taskSidebarQA) return window.taskSidebarQA.invoke(command, args);\n  if (desktop) {",
            );
      },
    },
  ],
});
await vite.listen();
console.log("TASK_SIDEBAR_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    recordVideo: { dir: output, size: { width: 1440, height: 940 } },
  });
  const page = await context.newPage(),
    checks = [],
    errors = [];
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => errors.push(error.message));
  const key = "lumo.task-board.preferences.v1";
  const sidebar = page.getByRole("complementary", { name: "任务管理导航" });
  const handle = page.getByRole("separator", { name: "调整任务导航宽度" });
  const width = () =>
    sidebar.evaluate(async (element) => {
      // Keyboard resizing and reopening animate the grid, pointer dragging does not.
      await Promise.all(
        element.parentElement.getAnimations().map((animation) => animation.finished),
      );
      return Math.round(element.getBoundingClientRect().width);
    });
  const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
  const drag = async (delta) => {
    const b = await handle.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + delta, b.y + b.height / 2, { steps: 20 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    assert.equal(
      await page.locator(".task-board-page").evaluate((el) => el.getAnimations().length),
      0,
    );
    await page.mouse.up();
    assert.equal(await page.locator(".resize-shield").count(), 0);
    assert(!(await page.locator("body").evaluate((el) => el.classList.contains("resizing"))));
  };
  let passed = false;
  try {
    await page.goto(vite.resolvedUrls.local[0]);
    await handle.waitFor();
    assert.equal(await width(), 220);
    await page.screenshot({ path: join(output, "01-default.png") });
    const main = page.locator(".inbox-workbench-main");
    const originalMain = await main.boundingBox();
    await drag(160);
    assert.equal(await width(), 380);
    assert.equal(Math.round((await main.boundingBox()).x - originalMain.x), 160);
    assert.equal((await stored()).sidebarWidth, 380);
    await page.screenshot({ path: join(output, "02-widened.png") });
    checks.push(
      "pointer drag widens the navigation and the board follows the boundary immediately",
    );
    await drag(1000);
    assert.equal(await width(), 420);
    await drag(-1000);
    assert.equal(await width(), 180);
    checks.push("drag clamps at 180 and 420 px and releases the drag shield");
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await width(), 196);
    await page.keyboard.press("End");
    assert.equal(await width(), 420);
    await page.keyboard.press("Home");
    assert.equal(await width(), 180);
    await page.keyboard.press("ArrowLeft");
    assert.equal(await width(), 180);
    await drag(180);
    assert.equal(await width(), 360);
    await page.getByRole("button", { name: "收起任务导航", exact: true }).click();
    assert(!(await sidebar.isVisible()));
    await page.getByRole("button", { name: "展开任务导航", exact: true }).click();
    assert.equal(await width(), 360);
    await page.reload();
    await handle.waitFor();
    assert.equal(await width(), 360);
    checks.push("keyboard controls, collapse/expand and reload preserve the chosen width");
    await handle.dblclick();
    assert(!(await sidebar.isVisible()));
    await page.getByRole("button", { name: "展开任务导航", exact: true }).click();
    assert.equal(await width(), 360);
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.screenshot({ path: join(output, "03-dark.png") });
    for (const viewWidth of [1050, 800, 390, 320, 1440]) {
      await page.setViewportSize({ width: viewWidth, height: 850 });
      const bounds = await sidebar.boundingBox();
      assert(bounds.width <= viewWidth - 48);
      assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
      assert.equal((await stored()).sidebarWidth, 360);
      if (viewWidth === 390) await page.screenshot({ path: join(output, "04-narrow.png") });
    }
    checks.push(
      "double-click collapse, dark theme and 320–1440 px layouts keep the sidebar inside the viewport",
    );
    const b = await handle.boundingBox();
    await page.mouse.move(b.x + 2, b.y + 80);
    await page.mouse.down();
    await page.mouse.move(b.x + 35, b.y + 80, { steps: 8 });
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.mouse.up();
    assert.equal(await page.locator(".resize-shield").count(), 0);
    checks.push("window blur ends an active resize without leaving a pointer shield");
    for (const [saved, expected] of [
      [{ sidebarWidth: 9999 }, 420],
      [{ sidebarWidth: -20 }, 180],
      [{ sidebarWidth: "bad" }, 220],
      [{ detailWidth: 820, compact: true, hidden: ["done"] }, 220],
    ]) {
      await page.evaluate(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved)), {
        key,
        saved,
      });
      await page.reload();
      await handle.waitFor();
      assert.equal(await width(), expected);
      assert.equal((await stored()).detailWidth, saved.detailWidth || 760);
    }
    await page.evaluate((key) => localStorage.setItem(key, "invalid json"), key);
    await page.reload();
    await handle.waitFor();
    assert.equal(await width(), 220);
    checks.push(
      "old, invalid and out-of-range preferences restore safely while keeping other view settings",
    );
    assert.deepEqual(errors, []);
    passed = true;
  } catch (error) {
    await page.screenshot({ path: join(output, "failure.png") });
    throw error;
  } finally {
    const report = { passed, syntheticTransport: true, checks, errors };
    await writeFile(join(output, "verification.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    await context.close();
    await page.video()?.saveAs(join(output, "sidebar-resize.webm"));
    await browser.close();
    await vite.close();
  }
}
