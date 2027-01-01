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
export const qa={calls:[],resources:[],probes:[],sends:[]};
const importItems=[
 {id:'qa-mcp',name:'示例 MCP',kind:'mcp',source:'/qa/source/mcp.json',description:'受控导入示例',enabled:true,alreadyImported:false},
 {id:'qa-skill',name:'示例 Skill',kind:'skill',source:'/qa/source/skills/example',description:'受控 Skill 包示例',enabled:true,alreadyImported:false}
];
const scenario=new URLSearchParams(location.search).get('scenario')||'connected';
let detectionAttempts=0;
export async function call(command,args={}) {
 qa.calls.push(command);
 if(command==='load_state')return JSON.parse(localStorage.getItem('lumo-preview')||'null');
 if(command==='save_state'){localStorage.setItem('lumo-preview',JSON.stringify(args.snapshot));return;}
 if(command==='detect_agents'){
  detectionAttempts++;
  if(scenario==='failure'||(scenario==='saved-a2a-retry'&&detectionAttempts===1))throw Error('连接检测暂时失败，请重试');
  qa.probes.push(args.agents.map(a=>({id:a.id,instanceId:a.instanceId})));
  return args.agents.filter(a=>a.id!=='qwen').map(a=>({id:a.id,installed:scenario==='unsupported-api'?a.id==='opencode':scenario!=='cold'&&a.id!=='opencode',readiness:scenario.startsWith('accounts')?(!a.instanceId||(a.instanceId==='personal')===(scenario==='accounts-reversed')?'ready':'login_required'):scenario==='login'?'login_required':scenario==='unknown'?'unknown':a.id==='claude'||a.protocol==='a2a'?'ready':'login_required'}));
 }
 if(command==='provider_account_options')return {hint:'登录由本机 CLI 发起。',interactive:false,canLogout:!!args.agent.instanceId};
 if(command==='library_directory')return '/qa/lumo';
 if(command==='scan_resources')return qa.resources;
 if(command==='preview_agent_import')return {directory:'/qa/source/'+args.agent.id,items:importItems.map(item=>({...item,alreadyImported:qa.resources.some(resource=>resource.id===item.id)})),warnings:[]};
 if(command==='import_agent_resources'){
  const imported=importItems.filter(item=>args.ids.includes(item.id)&&!qa.resources.some(resource=>resource.id===item.id)).map(item=>({id:item.id,name:item.name,kind:item.kind,path:'/qa/lumo/'+item.id,content:'{}',enabled:true}));
  qa.resources.push(...imported);return {imported,skipped:args.ids.length-imported.length,errors:[]};
 }
 if(command==='preview_agent_history')return {items:[],warnings:[]};
 if(command==='save_model_key')return;
 if(command==='a2a_save_auth')return;
 if(command==='load_model_key')return 'qa-test-only';
 if(command==='discover_agent_models')return [];
 if(command==='cli_install_inventory')return {installations:[],discovered:[]};
 if(command==='installation_tasks')return [];
 if(command==='cli_install_catalog')return {system:'macos',architecture:'aarch64',catalog:{checkedAt:'2026-12-24',agents:[{id:'claude',name:'Claude Code',documentation:'https://code.claude.com/docs',methods:[{id:'official',kind:'vendor',label:'官方安装方式',systems:['macos'],architectures:['aarch64']}]}]}};
 throw Error('浏览器验收没有执行原生操作：'+command);
}
export { call as callWithProgress };
`;
const entry = `
import React from 'react';import{createRoot}from'react-dom/client';import{App}from'./App';
import{useHub}from'./lib/store';import{prepareOnboarding,useOnboarding}from'./lib/onboarding';import{rememberAgentSelection}from'./lib/agent-selection';import{qa,call}from'./lib/bridge';
import'./styles.less';import'./theme.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
const agents=[{id:'codex',name:'Codex',command:'codex',args:[],env:{},protocol:'codex',color:'#587963',description:'QA'},{id:'claude',name:'Claude Code',command:'claude',args:[],env:{},protocol:'claude',color:'#c67b57',description:'QA'},{id:'opencode',name:'OpenCode',command:'opencode',args:[],env:{},protocol:'acp',color:'#555',description:'QA'},{id:'qwen',name:'Qwen Code',command:'qwen',args:[],env:{},protocol:'acp',color:'#555',description:'QA'}];
const scenario=new URLSearchParams(location.search).get('scenario')||'connected';
if(scenario.startsWith('saved-a2a')){
 agents.unshift({id:'remote-qa',name:'Remote QA',command:'',args:[],env:{},protocol:'a2a',color:'#555',description:'QA',a2a:{url:'https://remote.example.test/a2a',version:'1.0',binding:'JSONRPC',streaming:true}});
 if(!localStorage.getItem('lumo.onboarding.progress.v1')){
  const selection={agentId:'remote-qa',profileId:''};
  localStorage.setItem('lumo.onboarding.progress.v1',JSON.stringify({version:1,step:'connect',selection}));
  rememberAgentSelection(selection);
 }
}
const accounts=scenario.startsWith('accounts')?['work','personal'].map(id=>({id,agentId:'codex',name:id==='work'?'工作账号':'个人账号',createdAt:1})):[];
const saved=await call('load_state');
useHub.setState({...saved,ready:true,init:async()=>{},agents:saved?.agents||agents,detections:[],profiles:saved?.profiles||[],providerInstances:saved?.providerInstances||accounts,resources:saved?.resources||[],roles:[],plugins:[],workspaces:[],sessions:saved?.sessions||[],activeSession:saved?.activeSession||'',activeWorkspace:'',petEnabled:false,activityFloatEnabled:false,page:'workbench'});
window.__onboardingQA={qa,state:()=>useHub.getState(),onboarding:useOnboarding,remember:rememberAgentSelection};
useHub.setState({send:async(text,_files,options)=>{const session=useHub.getState().sessions.find(s=>s.id===options?.sessionId||s.id===useHub.getState().activeSession);qa.sends.push({text,agentId:session?.agentId,profileId:session?.profileId,providerInstanceId:session?.providerInstanceId});options?.onAccepted?.();}});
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
async function open(scenario = "connected", locale = "zh-CN") {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale });
  await context.addInitScript(() => localStorage.setItem("lumo.telemetry", "false"));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(origin + "?scenario=" + scenario);
  await page.locator(".setup-guide").waitFor();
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
  const connection = page.getByRole("region", { name: "连接 Agent", exact: true });
  assert.equal(await connection.getByRole("button", { name: /管理账号|A2A/ }).count(), 0);
  const detected = page.getByRole("group", { name: "可选 Agent", exact: true });
  assert.equal(await detected.getByRole("button").count(), 2);
  await detected
    .getByRole("button", { name: /^Codex/ })
    .getByText("未登录")
    .waitFor();
  assert.equal(
    await detected
      .getByRole("button", { name: /^Claude Code/ })
      .getByText("未登录")
      .count(),
    0,
  );
  assert.equal(
    await detected.getByRole("button", { name: /^Claude Code/ }).getAttribute("aria-pressed"),
    "true",
  );
  await detected.getByRole("button", { name: /^Codex/ }).click();
  await page.getByRole("button", { name: "连接账号", exact: true }).waitFor();
  assert.equal(await connection.locator(".setup-hint").count(), 0);
  assert.equal(
    await detected.getByRole("button", { name: /^Codex/ }).getAttribute("aria-pressed"),
    "true",
  );
  const executionTool = page.getByRole("combobox", { name: "选择接入的 Agent", exact: true });
  assert.equal((await executionTool.innerText()).trim(), "Codex");
  await executionTool.click();
  const options = page.getByRole("option");
  await options.nth(1).waitFor();
  assert.deepEqual(await options.allTextContents(), ["Codex", "Claude Code"]);
  await page.screenshot({
    path: join(output, "detected-agent-options.png"),
    animations: "disabled",
  });
  screenshots.push("detected-agent-options.png");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByText("已检测到", { exact: false }).count(), 0);
  await detected.getByRole("button", { name: /^Claude Code/ }).focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  assert.equal(
    await detected.getByRole("button", { name: /^Claude Code/ }).getAttribute("aria-pressed"),
    "true",
  );
  checks.push(
    "Only detected Agents appear by name; pointer and keyboard selection update the active connection",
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
  assert.equal(await page.getByRole("group", { name: "可选 Agent", exact: true }).count(), 0);
  const emptyExecutionTool = page.getByRole("combobox", { name: "选择接入的 Agent", exact: true });
  assert(await emptyExecutionTool.isDisabled());
  assert.equal((await emptyExecutionTool.innerText()).trim(), "暂无可选 Agent");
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
  const coldSetup = await page.locator(".setup-guide").elementHandle();
  const coldApiTab = page.getByRole("tab", { name: "我已有 API Key", exact: true });
  const coldModel = page.getByRole("dialog", { name: "添加模型配置", exact: true });
  await coldApiTab.click();
  const coldAddModel = page.getByRole("button", { name: "添加模型配置", exact: true });
  await coldAddModel.waitFor();
  assert.equal(await coldModel.count(), 0);
  await coldAddModel.click();
  await coldModel.getByRole("button", { name: "取消", exact: true }).click();
  await coldModel.waitFor({ state: "detached" });
  assert(await coldSetup.evaluate((node) => node === document.querySelector(".setup-guide")));
  assert.equal(await coldApiTab.getAttribute("aria-selected"), "true");
  await page.getByRole("button", { name: "暂时跳过", exact: true }).click();
  await page.locator(".setup-guide").waitFor({ state: "detached" });
  checks.push(
    "Empty environment opens the real installer and API form, returns to setup, and can skip without a model call",
  );
  await context.close();
  ({ context, page } = await open("unsupported-api"));
  await page.getByRole("tab", { name: "我已有 API Key", exact: true }).click();
  await page.getByRole("tabpanel", { name: "我已有 API Key", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 1);
  await page.getByRole("button", { name: "安装并连接", exact: true }).click();
  await page.getByRole("dialog", { name: "Agent 安装管理", exact: true }).waitFor();
  checks.push(
    "When the installed Agent uses its own models, API tab selection leaves installation explicit",
  );
  await context.close();
  ({ context, page } = await open("login"));
  const setup = page.locator(".setup-guide");
  const setupBeforeAccount = await setup.elementHandle();
  const primaryAccount = page.getByRole("button", { name: "连接账号", exact: true });
  const accountDialog = page.getByRole("dialog", { name: /账号管理/ });
  const detectionCount = () => page.evaluate(() => window.__onboardingQA.qa.probes.length);
  const beforeAccount = await detectionCount();
  await primaryAccount.click();
  await accountDialog.waitFor();
  assert(await setup.isVisible());
  assert(
    await setupBeforeAccount.evaluate((node) => node === document.querySelector(".setup-guide")),
  );
  assert(
    await accountDialog.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return node.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
      );
    }),
  );
  await page.screenshot({ path: join(output, "account-over-setup.png"), animations: "disabled" });
  screenshots.push("account-over-setup.png");
  await accountDialog.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await accountDialog.waitFor({ state: "detached" });
  await page.waitForFunction(
    () => document.activeElement === document.querySelector(".setup-primary"),
  );
  assert(
    await setupBeforeAccount.evaluate((node) => node === document.querySelector(".setup-guide")),
  );

  const accountPicker = page.getByRole("combobox", { name: "本次使用的账号", exact: true });
  await accountPicker.click();
  await page.getByRole("option", { name: "管理账号…", exact: true }).click();
  await accountDialog.waitFor();
  await page.keyboard.press("Escape");
  await accountDialog.waitFor({ state: "detached" });
  await accountPicker.waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "本次使用的账号",
  );
  assert(await primaryAccount.isEnabled());
  assert.equal(
    await detectionCount(),
    beforeAccount,
    "Closing account management re-scanned Agents",
  );
  checks.push(
    "Account management overlays the same guide, restores focus, and closes without detection",
  );
  const connectionTabs = page.getByRole("tablist", { name: "模型连接方式" });
  const accountTab = connectionTabs.getByRole("tab", { name: "沿用 Agent 账号" });
  const apiTab = connectionTabs.getByRole("tab", { name: "我已有 API Key" });
  assert(await connectionTabs.evaluate((element) => element.classList.contains("lumo-segmented")));
  assert.equal(await accountTab.getAttribute("aria-selected"), "true");
  assert(await page.getByRole("tabpanel", { name: "沿用 Agent 账号" }).isVisible());
  assert.equal(await page.getByText("沿用所选 Agent 的登录和模型", { exact: false }).count(), 0);
  await page.screenshot({ path: join(output, "account-tab.png"), animations: "disabled" });
  screenshots.push("account-tab.png");
  await accountTab.focus();
  await page.keyboard.press("ArrowRight");
  assert(await apiTab.evaluate((element) => document.activeElement === element));
  assert.equal(await accountTab.getAttribute("aria-selected"), "true");
  const nativePanel = page.getByRole("tabpanel", { name: "沿用 Agent 账号" });
  await nativePanel.locator(".model-picker--form").waitFor();
  assert.equal(await nativePanel.locator("details").count(), 0);
  const getPanelBounds = () => page.locator(".setup-panel").boundingBox();
  const nativeBounds = await getPanelBounds();
  const addModel = page.getByRole("dialog", { name: "添加模型配置", exact: true });
  const addModelButton = page.getByRole("button", { name: "添加模型配置", exact: true });
  const beforeModel = await detectionCount();
  await page.keyboard.press("Enter");
  await addModelButton.waitFor();
  assert.equal(await addModel.count(), 0);
  const apiBounds = await getPanelBounds();
  assert(Math.abs(apiBounds.height - nativeBounds.height) < 1);
  assert(Math.abs(apiBounds.y - nativeBounds.y) < 1);
  assert.equal(await apiTab.getAttribute("aria-selected"), "true");
  assert.equal(
    await page.getByRole("button", { name: "完成连接配置", exact: true }).isDisabled(),
    true,
  );
  await addModelButton.click();
  await addModel.waitFor();
  assert(
    await setupBeforeAccount.evaluate((node) => node === document.querySelector(".setup-guide")),
  );
  assert(await setup.isVisible());
  assert.equal(await setup.getAttribute("aria-hidden"), "true");
  assert(
    await addModel.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return node.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
      );
    }),
  );
  await page.screenshot({ path: join(output, "model-over-setup.png"), animations: "disabled" });
  screenshots.push("model-over-setup.png");
  await page.keyboard.press("Escape");
  await addModel.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "添加模型配置");
  await addModelButton.click();
  await addModel.getByLabel("配置名称", { exact: true }).fill("QA 模型");
  await addModel.getByLabel("Base URL", { exact: true }).fill("https://models.example.test/v1");
  await addModel.getByLabel("模型 ID", { exact: true }).fill("qa-model");
  await addModel.getByLabel("API Key", { exact: true }).fill("qa-test-only");
  await addModel.getByRole("button", { name: "保存配置", exact: true }).click();
  await addModel.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  const editModel = page.getByRole("dialog", { name: "编辑模型配置", exact: true });
  await page.getByRole("button", { name: "编辑模型配置", exact: true }).click();
  assert.equal(await editModel.getByLabel("配置名称", { exact: true }).inputValue(), "QA 模型");
  await editModel.getByLabel("配置名称", { exact: true }).fill("未保存的名称");
  await editModel.getByRole("button", { name: "取消", exact: true }).click();
  await editModel.waitFor({ state: "detached" });
  assert(
    await setupBeforeAccount.evaluate((node) => node === document.querySelector(".setup-guide")),
  );
  assert.equal(await detectionCount(), beforeModel);
  checks.push(
    "Adding and editing models overlays the same guide; dismissal restores focus and saving selects the profile without new detections",
  );
  const apiModelPicker = page.getByRole("combobox", { name: "选择已有模型配置", exact: true });
  const apiAgentPicker = page.getByRole("combobox", { name: "选择接入的 Agent", exact: true });
  await page
    .getByRole("group", { name: "可选 Agent", exact: true })
    .getByRole("button", { name: /^Codex/ })
    .click();
  assert.equal(await apiTab.getAttribute("aria-selected"), "true");
  assert.equal((await apiAgentPicker.innerText()).trim(), "Codex");
  assert.match(await apiModelPicker.innerText(), /QA 模型/);
  await apiAgentPicker.click();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  assert.equal(await apiTab.getAttribute("aria-selected"), "true");
  assert.equal((await apiAgentPicker.innerText()).trim(), "Claude Code");
  assert.match(await apiModelPicker.innerText(), /QA 模型/);
  checks.push("Switching Agents by card or dropdown preserves the selected API profile");
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  assert.match(
    await page.getByRole("combobox", { name: "选择已有模型配置", exact: true }).innerText(),
    /QA 模型/,
  );
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.qa.calls.includes("probe_model")),
    false,
  );
  assert.equal(await apiTab.getAttribute("aria-selected"), "true");
  assert(await page.getByRole("tabpanel", { name: "我已有 API Key" }).isVisible());
  for (const hint of ["模型负责生成内容", "实际可用性将在首次任务中确认", "模型费用遵循"]) {
    assert.equal(await page.getByText(hint, { exact: false }).count(), 0);
  }
  await accountTab.click();
  await page.getByRole("button", { name: "连接账号", exact: true }).waitFor();
  await apiTab.click();
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: /^Claude Code/ })
      .getByText("未登录")
      .count(),
    0,
  );
  checks.push(
    "Shared connection tabs support pointer and keyboard selection without redundant hints",
  );
  await page.screenshot({ path: join(output, "api-connected.png") });
  screenshots.push("api-connected.png");
  checks.push(
    "Native login is optional for a compatible saved API model; save does not run a probe",
  );
  await context.close();
  ({ context, page } = await open("saved-a2a-retry"));
  const remoteTab = page.getByRole("tab", { name: "A2A Agent", exact: true });
  const remotePicker = page.getByRole("combobox", { name: "选择 A2A Agent", exact: true });
  const addRemote = page.getByRole("button", { name: "添加 A2A Agent", exact: true });
  const remoteForm = page.getByRole("dialog", { name: "添加 A2A Agent", exact: true });
  const guide = page.locator(".setup-guide");
  const guideBeforeRemote = await guide.elementHandle();
  await page.getByRole("alert").filter({ hasText: "连接检测暂时失败" }).waitFor();
  assert.equal(await remoteTab.getAttribute("aria-selected"), "true");
  assert(await page.locator(".setup-primary").isDisabled());
  await page.getByRole("button", { name: "重新检测连接", exact: true }).click();
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  checks.push(
    "A saved A2A selection remains selected when initial detection fails and can be retried",
  );
  await remotePicker.waitFor();
  assert.equal(await remoteTab.getAttribute("aria-selected"), "true");
  assert.equal((await remotePicker.innerText()).trim(), "Remote QA");
  const remoteBounds = await getPanelBounds();
  await page.getByRole("tab", { name: "沿用 Agent 账号", exact: true }).click();
  const localBounds = await getPanelBounds();
  assert(Math.abs(remoteBounds.height - localBounds.height) < 1);
  assert(Math.abs(remoteBounds.y - localBounds.y) < 1);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await addRemote.waitFor();
  assert.equal(await remoteForm.count(), 0);
  await addRemote.click();
  await remoteForm.waitFor();
  assert.equal(await guide.getAttribute("aria-hidden"), "true");
  await page.keyboard.press("Escape");
  await remoteForm.waitFor({ state: "detached" });
  await page.waitForFunction(
    () => document.activeElement?.textContent?.trim() === "添加 A2A Agent",
  );
  await addRemote.click();
  await remoteForm.getByLabel("名称", { exact: true }).fill("新增远端 QA");
  await remoteForm.getByLabel("服务地址", { exact: true }).fill("https://new.example.test/a2a");
  await remoteForm.getByRole("button", { name: "保存", exact: true }).click();
  await remoteForm.waitFor({ state: "detached" });
  assert(
    await guideBeforeRemote.evaluate((node) => node === document.querySelector(".setup-guide")),
  );
  assert.equal((await remotePicker.innerText()).trim(), "新增远端 QA");
  await remotePicker.click();
  await page.getByRole("option", { name: "Remote QA", exact: true }).click();
  assert.equal((await remotePicker.innerText()).trim(), "Remote QA");
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await guide.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => window.__onboardingQA.state().sessions[0]?.agentId),
    "remote-qa",
  );
  checks.push(
    "A2A selection is restored, can be added or changed in place, and opens a remote session",
  );
  checks.push(
    "The account model picker starts expanded and switching connection tabs keeps the panel stationary",
  );
  await context.close();
  for (const reversed of [false, true]) {
    ({ context, page } = await open(reversed ? "accounts-reversed" : "accounts"));
    const accountDialog = page.getByRole("dialog", { name: /账号管理/ });
    await page
      .getByRole("group", { name: "可选 Agent", exact: true })
      .getByRole("button", { name: /^Codex/ })
      .click();
    const picker = page.getByRole("combobox", { name: "本次使用的账号", exact: true });
    const choose = async (label) => {
      await picker.click();
      await page.getByRole("option", { name: label, exact: true }).click();
    };
    const refresh = async () => {
      await page.getByRole("button", { name: "重新检测连接", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector(".setup-header button")?.disabled);
    };
    const reason = page.locator(".setup-connection-flow .setup-hint");
    const tag = page.getByRole("button", { name: /^Codex/ }).getByText("未登录", { exact: true });
    const checkConnection = async (ready) => {
      await page
        .getByRole("button", { name: ready ? "进入工作台" : "连接账号", exact: true })
        .waitFor();
      assert.equal(await reason.count(), 0);
      assert.equal(await tag.count(), ready ? 0 : 1);
    };
    await choose("工作账号");
    await refresh();
    await checkConnection(!reversed);
    const beforeManage = await detectionCount();
    await choose("管理账号…");
    await accountDialog.waitFor();
    const currentAccount = accountDialog.getByRole("combobox", { name: "管理账号实例" });
    assert.match(await currentAccount.innerText(), /工作账号/);
    await currentAccount.click();
    await page.getByRole("option", { name: "个人账号", exact: true }).click();
    await accountDialog.getByRole("button", { name: "检查登录", exact: true }).click();
    await accountDialog.getByRole("button", { name: "为本次连接选择此账号", exact: true }).click();
    await accountDialog.waitFor({ state: "detached" });
    assert.match(await picker.innerText(), /个人账号/);
    await checkConnection(reversed);
    assert.equal(await detectionCount(), beforeManage + 1);
    assert.deepEqual(await page.evaluate(() => window.__onboardingQA.qa.probes.at(-1)), [
      { id: "codex", instanceId: "personal" },
    ]);
    await choose("工作账号");
    await choose("个人账号");
    await checkConnection(reversed);
    await refresh();
    await checkConnection(reversed);
    await choose("工作账号");
    await checkConnection(!reversed);
    await choose("默认账号");
    await checkConnection(true);
    await page.screenshot({
      path: join(output, reversed ? "accounts-reversed.png" : "accounts.png"),
    });
    await context.close();
  }
  checks.push(
    "Work/personal/default account detections are isolated and restored in both login-state directions",
  );
  ({ context, page } = await open("login", "en-US"));
  const englishCard = page
    .getByRole("group", { name: "Available agents" })
    .getByRole("button", { name: /Claude Code/ });
  await englishCard.getByText("Not signed in", { exact: true }).waitFor();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert(
      await englishCard.evaluate((card) => {
        const name = card.querySelector("strong").getBoundingClientRect();
        const tag = card.querySelector(".setup-detected-agent-tag").getBoundingClientRect();
        const check = card.querySelector("svg").getBoundingClientRect();
        return name.right <= tag.left && tag.right <= check.left;
      }),
    );
  }
  const narrowBounds = await getPanelBounds();
  for (const name of ["I have an API key", "A2A Agent"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    await page.getByRole("tabpanel", { name, exact: true }).waitFor();
    assert(Math.abs((await getPanelBounds()).height - narrowBounds.height) < 1);
  }
  checks.push("The localized sign-in tag fits between the Agent name and selection check");
  checks.push("All three English connection tabs fit the same panel height at 320px");
  await context.close();
  ({ context, page } = await open("login"));
  await page.getByRole("button", { name: "暂时跳过", exact: true }).click();
  await page.locator(".setup-guide").waitFor({ state: "detached" });
  await page.evaluate(() => {
    window.__onboardingQA.remember({
      agentId: "codex",
      profileId: "",
      nativeModel: "chosen-model",
    });
    window.__onboardingQA.state().update({
      profiles: [
        {
          id: "company",
          name: "公司网关",
          protocol: "auto",
          baseUrl: "https://example.test/v1",
          model: "company-model",
          hasKey: true,
        },
      ],
    });
  });
  await page.getByRole("status").filter({ hasText: "请先连接所选 Agent 的账号" }).waitFor();
  await page.getByRole("textbox").fill("保留当前原生账号执行任务");
  await page.getByRole("button", { name: "发送任务", exact: true }).click();
  await page.waitForFunction(() => window.__onboardingQA.qa.sends.length === 1);
  assert.deepEqual(
    await page.evaluate(() => {
      const { agentId, profileId } = window.__onboardingQA.qa.sends[0];
      return { agentId, profileId };
    }),
    { agentId: "codex", profileId: "" },
  );
  checks.push(
    "Ordinary workbench send retains the displayed native choice and login hint despite an available company API profile",
  );
  await page.evaluate(() => {
    const hub = window.__onboardingQA.state();
    const sample = {
      id: "failed-sample",
      name: "Failed sample",
      mode: "single",
      agentId: "codex",
      profileId: "",
      workspaceId: "",
      nativeIds: {},
      created: 1,
      status: "completed",
      messages: [
        {
          id: "original",
          role: "assistant",
          status: "error",
          runId: "original-run",
          time: 2,
          blocks: [],
        },
        {
          id: "later",
          role: "assistant",
          status: "completed",
          runId: "later-run",
          time: 3,
          blocks: [],
        },
      ],
    };
    window.__onboardingQA.onboarding.setState({
      loaded: true,
      progress: {
        version: 1,
        step: "task",
        startedAt: 1,
        sampleSessionId: sample.id,
        sampleRunId: "original-run",
        selection: { agentId: "codex", profileId: "" },
      },
      error: "",
    });
    hub.update({ sessions: [sample], activeSession: sample.id });
  });
  await page.getByRole("button", { name: "重新体验", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "重新检查产物", exact: true }).count(), 0);
  await page.screenshot({ path: join(output, "failed-original-later-success.png") });
  checks.push(
    "Failed original sample remains retryable after a later successful run in the same session",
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
  ({ context, page } = await open());
  const agentList = page.getByRole("group", { name: "可选 Agent", exact: true });
  await agentList.getByRole("button", { name: /^Claude Code/ }).waitFor();
  await page.setViewportSize({ width: 1050, height: 700 });
  const panel = page.getByRole("region", { name: "连接 Agent", exact: true });
  const listSize = () =>
    agentList.evaluate((element) => ({
      height: element.clientHeight,
      content: element.scrollHeight,
    }));
  const shortList = await listSize();
  assert.equal(shortList.height, shortList.content);
  const addAgents = (names) =>
    page.evaluate((names) => {
      const hub = window.__onboardingQA.state();
      const template = hub.agents.find(({ id }) => id === "opencode");
      const agents = names.map((name) => ({ ...template, id: `qa-${name}`, name }));
      hub.update({
        agents: [...hub.agents, ...agents],
        detections: [
          ...hub.detections,
          ...agents.map(({ id }) => ({ id, installed: true, readiness: "ready" })),
        ],
      });
    }, names);
  await addAgents(["Gemini CLI", "OpenCode", "Cursor", "Kimi", "Qwen Code", "Kiro CLI", "Pi"]);
  const pi = agentList.getByRole("button", { name: "Pi", exact: true });
  await pi.waitFor();
  const longList = await listSize();
  assert(longList.height > shortList.height && longList.content > longList.height);
  const panelHeight = (await panel.boundingBox()).height;
  await page.screenshot({
    path: join(output, "detected-agent-scroll.png"),
    animations: "disabled",
  });
  screenshots.push("detected-agent-scroll.png");

  await addAgents(["QA Agent 1", "QA Agent 2", "QA Agent 3", "QA Agent 4"]);
  const overflowAgent = agentList.getByRole("button", { name: "QA Agent 4", exact: true });
  await overflowAgent.waitFor();
  const longerList = await listSize();
  assert.equal(longerList.height, longList.height);
  assert(longerList.content > longList.content);
  assert.equal((await panel.boundingBox()).height, panelHeight);
  const setupViewport = page.locator(".setup-guide");
  const scrollBefore = await setupViewport.evaluate((element) => element.scrollTop);
  await agentList.hover();
  await page.mouse.wheel(0, 84);
  await page.waitForFunction(() => document.querySelector(".setup-detected-list").scrollTop > 0);
  assert.equal(await setupViewport.evaluate((element) => element.scrollTop), scrollBefore);
  await overflowAgent.click();
  assert.equal(await overflowAgent.getAttribute("aria-pressed"), "true");
  assert.equal(
    (
      await panel.getByRole("combobox", { name: "选择接入的 Agent", exact: true }).innerText()
    ).trim(),
    "QA Agent 4",
  );
  checks.push(
    "Long agent lists scroll independently, keep the panel height stable and allow selection",
  );
  await context.close();
  ({ context, page } = await open("failure"));
  await page.getByRole("alert").filter({ hasText: "连接检测暂时失败" }).waitFor();
  await page.getByRole("button", { name: "安装并连接", exact: true }).click();
  await page.getByRole("dialog", { name: "Agent 安装管理" }).waitFor();
  await page.getByRole("button", { name: "关闭安装管理", exact: true }).click();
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
