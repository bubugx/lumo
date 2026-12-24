import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { build, preview } from "vite";

// Production App and connection forms. Only native IPC is controlled here;
// actual CLI execution and file delivery are checked by the native acceptance.
const output = resolve(process.env.LUMO_ONBOARDING_QA_OUTPUT || "work/qa/onboarding");
await mkdir(output, { recursive: true });
const frontend = await mkdtemp(join(tmpdir(), "lumo-onboarding-web-"));
const bridgeSource = `
export const desktop=false,uid=()=>crypto.randomUUID(),errorText=e=>e.message||String(e);
export const chooseDirectory=async()=>null,chooseFile=async()=>null,formatTime=value=>String(value);
export const qa={calls:[],resources:[]};
const importItems=[
 {id:'qa-mcp',name:'示例 MCP',kind:'mcp',source:'/qa/source/mcp.json',description:'受控导入示例',enabled:true,alreadyImported:false},
 {id:'qa-skill',name:'示例 Skill',kind:'skill',source:'/qa/source/skills/example',description:'受控 Skill 包示例',enabled:true,alreadyImported:false}
];
const scenario=new URLSearchParams(location.search).get('scenario')||'connected';
export async function call(command,args={}) {
 qa.calls.push(command);
 if(command==='load_state')return JSON.parse(localStorage.getItem('lumo-preview')||'null');
 if(command==='save_state'){localStorage.setItem('lumo-preview',JSON.stringify(args.snapshot));return;}
 if(command==='detect_agents'){
  if(scenario==='failure')throw Error('连接检测暂时失败，请重试');
  return args.agents.map(a=>({id:a.id,installed:scenario!=='cold',readiness:scenario==='login'?'login_required':scenario==='unknown'?'unknown':a.id==='claude'?'ready':'login_required'}));
 }
 if(command==='library_directory')return '/qa/lumo';
 if(command==='scan_resources')return qa.resources;
 if(command==='preview_agent_import')return {directory:'/qa/source/'+args.agent.id,items:importItems.map(item=>({...item,alreadyImported:qa.resources.some(resource=>resource.id===item.id)})),warnings:[]};
 if(command==='import_agent_resources'){
  const imported=importItems.filter(item=>args.ids.includes(item.id)&&!qa.resources.some(resource=>resource.id===item.id)).map(item=>({id:item.id,name:item.name,kind:item.kind,path:'/qa/lumo/'+item.id,content:'{}',enabled:true}));
  qa.resources.push(...imported);return {imported,skipped:args.ids.length-imported.length,errors:[]};
 }
 if(command==='preview_agent_history')return {items:[],warnings:[]};
 if(command==='save_model_key')return;
 if(command==='load_model_key')return 'qa-test-only';
 if(command==='discover_agent_models')return [];
 if(command==='cli_install_inventory')return {installations:[],discovered:[]};
 if(command==='installation_tasks')return [];
 if(command==='cli_install_catalog')return {system:'macos',architecture:'aarch64',catalog:{checkedAt:'2026-12-24',agents:[{id:'claude',name:'Claude Code',documentation:'https://code.claude.com/docs',methods:[{id:'official',kind:'vendor',label:'官方安装方式',systems:['macos'],architectures:['aarch64']}]}]}};
 throw Error('浏览器验收没有执行原生操作：'+command);
}
`;
const entry = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';
import{useHub}from'./lib/store';import{prepareOnboarding}from'./lib/onboarding';import{qa,call}from'./lib/bridge';
import'./styles.less';import'./theme.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
const agents=[{id:'codex',name:'Codex',command:'codex',args:[],env:{},protocol:'codex',color:'#587963',description:'QA'},{id:'claude',name:'Claude Code',command:'claude',args:[],env:{},protocol:'claude',color:'#c67b57',description:'QA'}];
const saved=await call('load_state');
useHub.setState({...saved,ready:true,init:async()=>{},agents:saved?.agents||agents,detections:[],profiles:saved?.profiles||[],providerInstances:saved?.providerInstances||[],resources:saved?.resources||[],roles:[],plugins:[],workspaces:[],sessions:saved?.sessions||[],activeSession:saved?.activeSession||'',activeWorkspace:'',petEnabled:false,activityFloatEnabled:false,page:'workbench'});
window.__onboardingQA={qa,state:()=>useHub.getState()};
const initialOnboarding=await prepareOnboarding();
createRoot(document.getElementById('root')).render(<App initialOnboarding={initialOnboarding}/>);
`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "error",
  build: { outDir: frontend, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "onboarding-acceptance",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === "\0onboarding-qa-bridge") return source;
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return /\/components\/Agent(?:History)?Import\.tsx$/.test(importer)
            ? "\0onboarding-qa-import-bridge"
            : "\0onboarding-qa-bridge";
      },
      load(id) {
        if (id === "\0onboarding-qa-bridge") return bridgeSource;
        // Import panels exercise their production preview/confirm behavior with
        // controlled IPC, while App itself retains the browser lifecycle.
        if (id === "\0onboarding-qa-import-bridge")
          return `export {call,chooseDirectory,errorText} from ${JSON.stringify("\0onboarding-qa-bridge")};export const desktop=true;`;
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return entry;
      },
    },
  ],
});
const server = await preview({
  root: resolve("apps/desktop"),
  configFile: false,
  build: { outDir: frontend },
  preview: { host: "127.0.0.1", port: 0, strictPort: true },
});
const origin = server.resolvedUrls.local[0];
console.log("ONBOARDING_QA_URL " + origin);
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-unsafe-swiftshader"],
});
const checks = [],
  screenshots = [],
  errors = [];
async function open(scenario = "connected") {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("lumo.telemetry", "false"));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(origin + "?scenario=" + scenario);
  await page.locator(".setup-guide").waitFor();
  await page.getByRole("button", { name: "暂时跳过", exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector(".setup-header button")?.disabled);
  return { context, page };
}
// The controlled browser bridge is not native. Apply only the production Mac
// layout class here; the actual traffic-light placement is checked in WebKit.
async function checkMacHeader(page, rootSelector, brandSelector) {
  await page.locator(rootSelector).evaluate((element) => element.classList.add("native-mac"));
  await page.evaluate(() => document.fonts.ready);
  const brand = await page.locator(brandSelector).boundingBox();
  const inset = await page.evaluate(() =>
    parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--mac-window-controls-inset"),
    ),
  );
  assert(brand && brand.x >= inset, "Brand overlaps the native window-control area");
}
async function headerGeometry(page) {
  await page.evaluate(() => document.fonts.ready);
  return page.locator(".onboarding-header").evaluate((header) => {
    const brand = header.querySelector(".onboarding-brand").getBoundingClientRect();
    const skip = header.querySelector("button").getBoundingClientRect();
    return {
      brandLeft: brand.left,
      brandCenterY: brand.top + brand.height / 2,
      skipRight: skip.right,
      skipCenterY: skip.top + skip.height / 2,
    };
  });
}
function assertHeaderAlignment(setup, tour) {
  for (const key of Object.keys(setup))
    assert(Math.abs(setup[key] - tour[key]) < 1, `Setup and feature tour headers differ at ${key}`);
}
let passed = false;
try {
  let { context, page } = await open();
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  const detected = page.getByRole("group", { name: "已检测到的 Agent", exact: true });
  assert.equal(await detected.getByRole("button").count(), 2);
  await detected.getByRole("button", { name: /^Codex/ }).click();
  await page.getByRole("button", { name: "连接账号", exact: true }).waitFor();
  assert.equal(
    await detected.getByRole("button", { name: /^Codex/ }).getAttribute("aria-pressed"),
    "true",
  );
  assert.match(
    await page.getByRole("combobox", { name: "选择接入的 Agent", exact: true }).innerText(),
    /Codex/,
  );
  await detected.getByRole("button", { name: /^Claude Code/ }).focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  assert.equal(
    await detected.getByRole("button", { name: /^Claude Code/ }).getAttribute("aria-pressed"),
    "true",
  );
  checks.push(
    "All detected Agents are visible; pointer and keyboard selection update the active connection",
  );
  assert.equal(
    await page.evaluate(() =>
      document.querySelector("[role=dialog]").contains(document.activeElement),
    ),
    true,
  );
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.qa.calls.includes("probe_model")),
    false,
  );
  checks.push("Connected configuration selected; no paid model probe on opening setup");
  await page.screenshot({ path: join(output, "connected-light.png") });
  screenshots.push("connected-light.png");
  await checkMacHeader(page, ".setup-guide", ".setup-header > span");
  await page.screenshot({ path: join(output, "mac-connected-light.png") });
  screenshots.push("mac-connected-light.png");
  const detectionsBeforeMigration = await page.evaluate(
    () => window.__onboardingQA.qa.calls.filter((command) => command === "detect_agents").length,
  );
  await page.getByRole("button", { name: "从其他 Agent 导入", exact: true }).click();
  const migration = page.getByRole("dialog", { name: "从其他 Agent 导入", exact: true });
  await migration.waitFor();
  assert.equal(await page.getByRole("dialog").count(), 1);
  assert.match(
    await migration.getByRole("combobox", { name: "导入来源 Agent", exact: true }).innerText(),
    /Claude Code/,
  );
  await migration.getByRole("tab", { name: /MCP 工具/ }).waitFor();
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.qa.calls.includes("import_agent_resources")),
    false,
  );
  await page.screenshot({ path: join(output, "import-preview.png") });
  screenshots.push("import-preview.png");
  await migration.getByRole("button", { name: "导入 2 项", exact: true }).click();
  await migration.getByText("已导入 2 项配置", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__onboardingQA.state().resources.length), 2);
  await migration.getByRole("button", { name: "历史会话", exact: true }).click();
  await migration.getByText("未发现历史会话，可手动选择历史目录。", { exact: true }).waitFor();
  await migration.getByRole("button", { name: "返回连接设置", exact: true }).click();
  await page.locator(".setup-guide").waitFor();
  await page.waitForFunction(() => !document.querySelector(".setup-header button")?.disabled);
  assert.equal(
    await page.evaluate(
      () => window.__onboardingQA.qa.calls.filter((command) => command === "detect_agents").length,
    ),
    detectionsBeforeMigration,
    "Returning from migration must preserve the current Agent detections",
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByRole("button", { name: "从其他 Agent 导入", exact: true }).click();
    await migration.getByRole("tab", { name: /MCP 工具/ }).waitFor();
    await migration.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await page.locator(".setup-guide").waitFor();
    await page.waitForFunction(() => !document.querySelector(".setup-header button")?.disabled);
  }
  assert.equal(
    await page.evaluate(
      () => window.__onboardingQA.qa.calls.filter((command) => command === "detect_agents").length,
    ),
    detectionsBeforeMigration,
    "Repeatedly opening and closing migration must not start detection again",
  );
  await page.getByRole("button", { name: "重新检测连接", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".setup-header button")?.disabled);
  assert.equal(
    await page.evaluate(
      () => window.__onboardingQA.qa.calls.filter((command) => command === "detect_agents").length,
    ),
    detectionsBeforeMigration + 1,
    "An explicit refresh must still probe the current Agent environment",
  );
  checks.push(
    "Repeated migration visits preserve detection results; an explicit refresh still detects Agents",
  );
  assert.match(
    await page.getByRole("combobox", { name: "选择接入的 Agent", exact: true }).innerText(),
    /Claude Code/,
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.__onboardingQA.qa.calls.filter((command) => command === "import_agent_resources")
          .length,
    ),
    1,
  );
  checks.push(
    "Startup migration previews and imports selected resources only after confirmation, exposes history, and returns with the connection preserved",
  );
  await checkMacHeader(page, ".setup-guide", ".setup-header > span");
  const setupHeader = await headerGeometry(page);
  await page.getByRole("button", { name: "了解 Lumo 的功能", exact: true }).click();
  await page.locator(".onboarding.step-welcome").waitFor();
  assert.equal(await page.getByRole("group", { name: "引导步骤" }).getByRole("button").count(), 6);
  await checkMacHeader(page, ".onboarding", ".onboarding-brand");
  assertHeaderAlignment(setupHeader, await headerGeometry(page));
  await page.setViewportSize({ width: 1050, height: 550 });
  await checkMacHeader(page, ".onboarding", ".onboarding-brand");
  const shortTourHeader = await headerGeometry(page);
  await page.screenshot({ path: join(output, "mac-tour-short.png") });
  screenshots.push("mac-tour-short.png");
  await page.getByRole("button", { name: "跳过引导", exact: true }).click();
  await page.locator(".setup-guide").waitFor();
  await checkMacHeader(page, ".setup-guide", ".setup-header > span");
  assertHeaderAlignment(await headerGeometry(page), shortTourHeader);
  await page.screenshot({ path: join(output, "mac-setup-short.png") });
  screenshots.push("mac-setup-short.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.getByRole("region", { name: "开始第一项工作", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.state().sessions[0].agentId),
    "claude",
  );
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.state().sessions[0].messages.length),
    0,
  );
  await page.reload();
  await page.getByRole("region", { name: "开始第一项工作", exact: true }).waitFor();
  assert.equal(await page.locator(".setup-guide").count(), 0);
  await page.getByRole("button", { name: "开始自己的任务", exact: true }).click();
  await page
    .getByRole("region", { name: "开始第一项工作", exact: true })
    .waitFor({ state: "detached" });
  checks.push(
    "Optional six-page tour returns to setup; selection enters workbench; reload resumes without replay; own task dismisses sample",
  );
  checks.push(
    "Setup and optional tour headers align and reserve the macOS window-control area, including short windows",
  );
  await context.close();
  ({ context, page } = await open("cold"));
  assert.equal(await page.getByRole("group", { name: "已检测到的 Agent", exact: true }).count(), 0);
  const detectionsBeforeInstall = await page.evaluate(
    () => window.__onboardingQA.qa.calls.filter((command) => command === "detect_agents").length,
  );
  await page.getByRole("button", { name: "安装并连接", exact: true }).click();
  await page.getByRole("dialog").filter({ hasText: "Agent 安装管理" }).waitFor();
  await page.getByRole("button", { name: "关闭安装管理", exact: true }).click();
  await page.locator(".setup-guide").waitFor();
  await page.waitForFunction(() => !document.querySelector(".setup-header button")?.disabled);
  assert.equal(
    await page.evaluate(
      () => window.__onboardingQA.qa.calls.filter((command) => command === "detect_agents").length,
    ),
    detectionsBeforeInstall + 1,
    "Returning from installation must still update Agent detections",
  );
  await page.getByRole("button", { name: "我已有 API Key", exact: true }).click();
  await page.getByRole("dialog").filter({ hasText: "添加模型配置" }).waitFor();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.locator(".setup-guide").waitFor();
  await page.getByRole("button", { name: "暂时跳过", exact: true }).click();
  await page.locator(".setup-guide").waitFor({ state: "detached" });
  checks.push(
    "Empty environment opens the real installer and API form, returns to setup, and can skip without a model call",
  );
  await context.close();
  ({ context, page } = await open("login"));
  await page.getByRole("button", { name: "连接账号", exact: true }).click();
  await page.getByRole("dialog").filter({ hasText: "账号管理" }).waitFor();
  await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await page.locator(".setup-guide").waitFor();
  await page.getByRole("button", { name: "我已有 API Key", exact: true }).click();
  await page.getByLabel("配置名称", { exact: true }).fill("QA 模型");
  await page.getByLabel("Base URL", { exact: true }).fill("https://models.example.test/v1");
  await page.getByLabel("模型 ID", { exact: true }).fill("qa-model");
  await page.getByLabel("API Key", { exact: true }).fill("qa-test-only");
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  await page
    .getByRole("group", { name: "已检测到的 Agent", exact: true })
    .getByRole("button", { name: /^Claude Code/ })
    .click();
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  assert.match(
    await page.getByRole("combobox", { name: "选择已有模型配置", exact: true }).innerText(),
    /QA 模型/,
  );
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.qa.calls.includes("probe_model")),
    false,
  );
  await page.screenshot({ path: join(output, "api-connected.png") });
  screenshots.push("api-connected.png");
  checks.push(
    "Native login is optional for a compatible saved API model; save does not run a probe",
  );
  await context.close();
  ({ context, page } = await open("unknown"));
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  for (const [theme, width, height] of [
    ["light", 320, 700],
    ["dark", 768, 700],
    ["light", 1024, 550],
    ["dark", 1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await page.evaluate(() => document.fonts.ready);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.locator(".setup-primary").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, theme + "-" + width + ".png") });
    screenshots.push(theme + "-" + width + ".png");
  }
  checks.push(
    "Unknown auth remains explicitly testable; light/dark, 320/768/1024/1440 widths and reduced motion fit",
  );
  await context.close();
  ({ context, page } = await open("failure"));
  await page.getByRole("alert").filter({ hasText: "连接检测暂时失败" }).waitFor();
  await page.getByRole("button", { name: "暂时跳过", exact: true }).click();
  await page.locator(".setup-guide").waitFor({ state: "detached" });
  checks.push("Detection errors remain visible and skip still exits");
  await context.close();
  assert.deepEqual(errors, []);
  passed = true;
} finally {
  await writeFile(
    join(output, "verification.json"),
    JSON.stringify({ passed, nativeBridge: false, checks, screenshots, errors, frontend }, null, 2),
  );
  console.log(JSON.stringify({ passed, checks, screenshots, errors }, null, 2));
  await browser.close();
  if (process.env.LUMO_QA_KEEP_OPEN === "1" && passed) {
    console.log("VISUAL_READY " + origin);
    await new Promise((done) => process.once("SIGINT", done));
  }
  await new Promise((done) => server.httpServer.close(done));
}
