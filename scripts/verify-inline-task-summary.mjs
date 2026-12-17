import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { build } from "vite";
import { chromium } from "playwright";

const arg = (key, fallback) => {
  const index = process.argv.indexOf(key);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = resolve(import.meta.dirname, "..");
const output = resolve(arg("--output", "work/qa/inline-task-summary"));
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(join(arg("--temp-root", tmpdir()), "inline-summary-"));
const site = resolve(arg("--site", join(temporary, "site")));
const checks = [],
  errors = [];
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{ActivityFloat}from'./components/ActivityFloat';import{SessionTaskDialog}from'./components/ConversationTask';
import{useHub}from'./lib/store';import{useTaskSummaries,applyTaskSummary}from'./lib/task-summaries';import{useTaskInbox}from'./lib/task-inbox';
import'./styles.less';import'./theme.less';import'../../../packages/ui/style.less';
const make=(id,name)=>({id,name,workspaceId:'project',created:1,mode:'single',agentId:'codex',profileId:'',roleIds:[],nativeIds:{},status:'completed',messages:[{id:id+'-user',role:'user',name:'你',time:Date.now(),blocks:[{id:id+'-text',type:'text',text:'请整理会话中的任务。'}]}]});
useHub.setState({activeSession:'a',page:'workbench',activityFloatEnabled:true,sessions:[make('a','合并 MR13 验证 Win 构建及蓝屏分析'),make('b','另一个会话')],workspaces:[{id:'project',name:'Lumo',path:'/fixture/lumo'}]});
const initial={id:'draft-a',sessionId:'a',sourceName:'合并 MR13 验证 Win 构建及蓝屏分析',agentName:'Codex',phase:'preparing',revision:1,startedAt:Date.now()-18000,updatedAt:Date.now(),title:'',instruction:'',manual:false,linked:true};
useTaskSummaries.setState({jobs:[initial],selectedId:undefined});
window.__qa={hub:useHub,summaries:useTaskSummaries,inbox:useTaskInbox,phase(phase){const job=useTaskSummaries.getState().jobs.find(j=>j.id==='draft-a');applyTaskSummary({...job,phase,revision:job.revision+1,updatedAt:Date.now(),...(phase==='ready'?{result:{title:'核验 Windows 构建与蓝屏原因',instruction:'检查构建回执和系统日志，复核修复并记录验证结果。'}}:{}),...(phase==='error'?{error:'模型连接中断，请重试或自行填写。'}:{})});},extra(){useTaskSummaries.setState(s=>({jobs:[...s.jobs,{...initial,id:'draft-message',messageId:'a-user',phase:'queued'}]}));}};
function Fixture(){const s=useHub();return <><div className='workbench' style={{height:'100vh',width:'100%',background:'var(--surface)'}}><div style={{maxWidth:760,padding:'60px 42px',color:'var(--text)'}}><h2>合并 MR13 验证 Win 构建及蓝屏分析</h2><p style={{lineHeight:1.8}}>请根据当前会话整理需要跟进的任务，并核对目标和验收要求。</p><p style={{marginTop:40,color:'var(--muted)'}}>任务生成在后台继续，进度显示在右侧“跟进为任务”的入口中。</p></div><ActivityFloat/></div><SessionTaskDialog/></>};
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
if (!process.argv.includes("--site"))
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "inline-summary-preview",
        enforce: "pre",
        resolveId(id, importer) {
          if (/(?:^|\/)bridge$/.test(id) && importer?.includes("/apps/desktop/src/"))
            return "\0inline-bridge";
          if (id === "@tauri-apps/api/event") return "\0inline-events";
        },
        load(id) {
          if (id === "\0inline-events")
            return "export const listen=async()=>()=>{};export const emit=async()=>{};";
          if (id === "\0inline-bridge")
            return `export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>String(e);export const formatTime=t=>new Date(t).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;window.__calls=[];export async function call(command,args={}){window.__calls.push({command,args});if(command==='session_deliveries')return{resources:[],errors:[]};if(command==='task_inbox_summary_list')return[];return[];}`;
        },
        transform(_code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
const server = createServer(async (req, res) => {
  try {
    const path = join(site, decodeURIComponent(new URL(req.url, "http://localhost").pathname));
    const file = path === site + "/" ? join(site, "index.html") : path;
    assert(file.startsWith(site + "/"));
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ channel: "chrome", headless: true });
let context, page;
let passed = false;
try {
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    recordVideo: { dir: temporary, size: { width: 1280, height: 800 } },
  });
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(url);
  const overview = page.getByRole("complementary", { name: "会话执行概览" });
  const entry = overview
    .locator(".conversation-task-link > button")
    .filter({ hasText: "跟进为任务" })
    .filter({
      has: page.locator(
        '[data-phase="preparing"], [data-phase="generating"], [data-phase="validating"]',
      ),
    });
  await entry.waitFor();
  assert.equal(await page.locator(".task-summary-tray").count(), 0);
  assert.equal(await page.locator("aside:visible").count(), 1);
  checks.push({
    name: "only the existing overview displays progress, including user-only conversations",
    passed: true,
  });
  await page.screenshot({ path: join(output, "inline-generating.png") });
  await page.waitForTimeout(650);
  await entry.click();
  const modal = page.getByRole("dialog", { name: "从会话创建任务" });
  await modal.waitFor();
  assert(await modal.getByRole("button", { name: "确认创建" }).isDisabled());
  await modal.getByRole("button", { name: "后台继续" }).click();
  await modal.waitFor({ state: "hidden" });
  assert(await entry.evaluate((node) => document.activeElement === node));
  checks.push({
    name: "clicking the inline row restores progress and backgrounding returns focus",
    passed: true,
  });
  await page.evaluate(() => window.__qa.phase("generating"));
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__qa.phase("validating"));
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__qa.phase("ready"));
  const review = overview
    .locator(".conversation-task-link > button")
    .filter({ hasText: "跟进为任务" })
    .filter({ has: page.locator('[data-phase="ready"]') });
  await review.waitFor();
  await page.screenshot({ path: join(output, "inline-ready.png") });
  await page.waitForTimeout(650);
  await review.click();
  await modal.waitFor();
  assert.equal(
    await modal.getByRole("textbox", { name: "任务名称" }).inputValue(),
    "核验 Windows 构建与蓝屏原因",
  );
  await modal.getByRole("textbox", { name: "任务名称" }).fill("审查后保留的任务名称");
  await modal.getByRole("button", { name: "稍后审查" }).click();
  await modal.waitFor({ state: "hidden" });
  await review.click();
  assert.equal(
    await modal.getByRole("textbox", { name: "任务名称" }).inputValue(),
    "审查后保留的任务名称",
  );
  await modal.getByRole("button", { name: "稍后审查" }).click();
  await modal.waitFor({ state: "hidden" });
  checks.push({ name: "ready status opens the existing review and preserves edits", passed: true });
  await page.evaluate(() => window.__qa.hub.setState({ activeSession: "b" }));
  await overview.waitFor({ state: "hidden" });
  await page.evaluate(() => window.__qa.hub.setState({ activeSession: "a" }));
  await review.waitFor();
  checks.push({ name: "drafts stay with their source conversation", passed: true });
  await page.evaluate(() => window.__qa.extra());
  const message = overview
    .locator(".conversation-task-link > button")
    .filter({ hasText: "消息任务" });
  await message.click();
  await modal.waitFor();
  assert((await modal.textContent()).includes("所选消息"));
  await modal.getByRole("button", { name: "后台继续" }).click();
  await modal.waitFor({ state: "hidden" });
  checks.push({
    name: "selected-message drafts share the same overview and open the correct source",
    passed: true,
  });
  for (const phase of ["error", "cancelled"]) {
    await page.evaluate((phase) => window.__qa.phase(phase), phase);
    const status = phase === "error" ? "生成失败" : "已停止";
    const row = overview
      .locator(".conversation-task-link > button")
      .filter({ hasText: "跟进为任务" })
      .filter({ hasText: status });
    await row.waitFor();
    await row.click();
    await modal.waitFor();
    assert(await modal.getByRole("button", { name: "重新生成" }).isEnabled());
    await modal.getByRole("button", { name: "稍后审查" }).click();
    await modal.waitFor({ state: "hidden" });
    checks.push({ name: "inline " + status + " retains recovery", passed: true });
  }
  await page.evaluate(() => window.__qa.phase("generating"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await entry.locator(".spin").evaluate((node) => getComputedStyle(node).animationName),
    "none",
  );
  assert.equal(
    await entry
      .locator(".conversation-task-draft-label")
      .evaluate((node) => getComputedStyle(node).animationName),
    "none",
  );
  checks.push({ name: "system reduced-motion setting stops both animations", passed: true });
  for (const theme of ["light", "dark"])
    for (const width of [292, 240, 200]) {
      await page.evaluate(
        ({ theme, width }) => {
          document.documentElement.dataset.theme = theme;
          document.querySelector(".execution-float").style.width = width + "px";
        },
        { theme, width },
      );
      const bounds = await entry.evaluate((node) => {
        const rect = node.getBoundingClientRect(),
          icon = node.querySelector(".conversation-task-action svg").getBoundingClientRect(),
          parent = node.closest("aside");
        return {
          width: rect.width,
          scrollWidth: node.scrollWidth,
          iconWidth: icon.width,
          parentWidth: parent.clientWidth,
          parentScrollWidth: parent.scrollWidth,
        };
      });
      assert(
        bounds.scrollWidth <= Math.ceil(bounds.width) &&
          bounds.parentScrollWidth <= bounds.parentWidth,
        JSON.stringify(bounds),
      );
      assert.equal(bounds.iconWidth, 15);
      await page.screenshot({ path: join(output, `inline-${theme}-${width}.png`) });
      checks.push({ name: `layout ${theme} ${width}px`, passed: true, ...bounds });
    }
  assert.deepEqual(errors, []);
  assert(
    !(await page.evaluate(() => window.__calls)).some(
      (call) => call.command === "task_inbox_summary_start",
    ),
  );
  passed = true;
} finally {
  if (!passed && page) {
    await page.screenshot({ path: join(output, "failure.png") }).catch(() => {});
    await writeFile(join(output, "failure-dom.html"), await page.content()).catch(() => {});
  }
  const video = page?.video();
  await context?.close();
  await browser.close();
  if (video) await rename(await video.path(), join(output, "inline-status-flow.webm"));
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        passed,
        checks,
        errors,
        url,
        site,
        note: "Production ActivityFloat and SessionTaskDialog; deterministic store events for visual states. Real generation is covered separately by native --summary acceptance.",
      },
      null,
      2,
    ),
  );
  if (!process.argv.includes("--serve") || !passed) server.close();
  else console.log("Preview server: " + url);
}
console.log("PASS inline summary: " + checks.length + " checks");
