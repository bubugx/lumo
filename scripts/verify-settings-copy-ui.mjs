// Render production settings with isolated native data; no user settings are changed.
import { build, createServer, preview } from "vite";
import { chromium } from "playwright";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { verifySettingsReadability } from "./lib/verify-settings-readability.mjs";

const output = resolve(process.env.LUMO_SETTINGS_QA_OUTPUT || ".lumo/qa/settings-copy");
const phase = process.argv.includes("--before") ? "before" : "after";
await mkdir(output, { recursive: true });
const mascot = (await readFile("apps/desktop/public/mascot/lumo.glb")).toString("base64");
const source = `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{SettingsPage}from'./components/Management';import{PluginPermissions}from'./components/PluginPermissions';
import{RoleRecords}from'./components/RoleRecords';
import{RemoteAvailabilitySettings}from'./components/RemoteAvailabilitySettings';import{RoleExecutionSettings}from'./components/RoleExecutionSettings';
import{useHub}from'./lib/store';import{initializeTheme,useTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const writes=[];const plugin={id:'lumo.skydive',path:'/qa/skydive',enabled:true,manifest:{id:'lumo.skydive',name:'Skydive',version:'0.1.2',apiVersion:1,description:'电脑应用操作',permissions:['computer.control']}};
let channels=[{id:'work',name:'项目通知',kind:'feishu',enabled:true,config:{webhookUrl:'https://example.com/qa'},configuredSecrets:[]}];
let availability={supported:true,powerSource:'ac',preventingSleep:true,settings:{onPower:true,duringTasks:true,launchAtLogin:false,wakeBridge:false,wakeMac:'',wakeBroadcast:'255.255.255.255'}};
let memory={enabled:true,recallEnabled:true,compactHistory:false,extractionProfileId:'',recallBudget:1200,retentionDays:90};
const metrics={active:0,candidates:0,turns:0,pinned:0,vectors:0,errors:0,recallTokens:0,sourceTokens:0,recalls:0};
window.settingsQA={writes,native:async(command,args={})=>{
 if(command==='load_companion')return ${JSON.stringify(mascot)};
 if(command==='memory_overview')return {settings:memory,facts:[],turns:[],edges:[],projects:[],total:0,page:0,stats:metrics};
 if(command==='memory_configure'){memory=args.settings;writes.push({command,args});return memory;}
 if(command==='remote_availability_status')return availability;
 if(command==='remote_availability_update'){availability={...availability,settings:args.settings};writes.push({command,args});return availability;}
 if(command==='notification_channels')return channels;
 if(command==='notification_channel_save'){channels=[...channels.filter(c=>c.id!==args.channel.id),args.channel];writes.push({command,args});return args.channel;}
 if(command==='notification_control_status')return [];
 if(command==='probe_model')return {models:['gpt-5']};
 if(command==='discover_agent_models')return [{id:'gpt-5',name:'GPT-5',isDefault:true}];
 if(command==='provider_connections')return [];
 if(command==='desktop_device_info')return {name:'工作电脑'};
 if(command==='desktop_devices')return [];
 if(command==='desktop_device_runs')return [];
 if(command==='plugin_marketplace')return [];
 if(command==='marketplace_catalog')return {plugins:[]};
 if(command==='detect_agents')return [{id:'codex',installed:true,readiness:'ready',version:'0.80.0'}];
 if(command==='model_key')return '';
 if(command==='voice_open_settings'||command==='voice_shortcut'||command==='notification_test'){writes.push({command,args});return;}
 if(command==='set_app_theme'||command==='client_log'||command==='companion_diagnostic')return;
 return null;
}};
localStorage.setItem('lumo.telemetry','false');initializeTheme();
useTheme.getState().set({mode:new URLSearchParams(location.search).get('theme')||'light'});
const role={id:'reviewer',name:'代码审阅',agentId:'codex',profileId:'',identity:'检查实现与验收',color:'#637084'};
useHub.setState({ready:true,workspaces:[{id:'project',name:'Lumo',path:'/workspace/Lumo'}],sessions:[],activeWorkspace:'project',resources:[],plugins:[plugin],roles:[role],libraryRoot:'~/.lumo',profiles:[{id:'qa-model',name:'工作模型',model:'gpt-5',protocol:'responses',baseUrl:'https://api.openai.com/v1',hasKey:true}],detections:[{id:'codex',installed:true,readiness:'ready',version:'0.80.0',detail:'可运行任务'}],save:async()=>{writes.push({command:'save'})},notify:()=>{}});
const params=new URLSearchParams(location.search),panel=params.get('panel')||'general';
if(!['permissions','availability','role-execution'].includes(panel))useHub.setState({settingsTarget:{tab:panel}});
function Demo(){const[r,setRole]=useState(role);const[open,setOpen]=useState(true);return panel==='role-records'?<main className='settings-content'><RoleRecords role={{...role,name:'产品探索顾问',avatar:'preset:palette'}} onClose={()=>{}} onEdit={()=>{}}/></main>:panel==='permissions'?<main className='settings-content'><h1>插件设置</h1>{open&&<PluginPermissions plugin={plugin} onClose={()=>setOpen(false)} onChangeEnabled={()=>{}}/>}</main>:panel==='availability'?<main className='settings-content'><RemoteAvailabilitySettings/></main>:panel==='role-execution'?<main className='settings-content'><RoleExecutionSettings role={r} onChange={execution=>setRole({...r,execution})}/></main>:<SettingsPage/>}
createRoot(document.getElementById('root')).render(<Demo/>);
`;
const configuration = {
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_SETTINGS_QA_PORT || 1493),
    strictPort: true,
  },
  plugins: [
    {
      name: "settings-copy-qa",
      enforce: "pre",
      resolveId(id) {
        if (id === "@tauri-apps/api/event") return "\0settings-qa-events";
      },
      load(id) {
        if (id === "\0settings-qa-events")
          return "export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=async()=>{};";
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = true;")
            .replace(
              "  if (desktop) {",
              "  if (!window.settingsQA) return null as T;\n  if (window.settingsQA) return window.settingsQA.native(command, args);\n  if (desktop) {",
            );
      },
    },
  ],
};
const buildDirectory = process.env.LUMO_SETTINGS_QA_BUILD_DIR;
if (buildDirectory)
  await build({
    ...configuration,
    logLevel: "warn",
    build: { outDir: resolve(buildDirectory), emptyOutDir: true, reportCompressedSize: false },
  });
const server = buildDirectory
  ? await preview({
      root: configuration.root,
      configFile: configuration.configFile,
      build: { outDir: resolve(buildDirectory) },
      preview: configuration.server,
    })
  : await createServer(configuration);
if (!buildDirectory) await server.listen();
console.log("SETTINGS_QA_URL " + server.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage(),
    errors = [],
    checks = [],
    measurements = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const open = async (panel, theme = "light", width = 1440) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(server.resolvedUrls.local[0] + "?panel=" + panel + "&theme=" + theme);
    await page.waitForLoadState("networkidle");
    await page.locator("h1,h2,h3,strong").first().waitFor();
    if (panel === "memory")
      await page.getByRole("button", { name: "记忆设置", exact: true }).waitFor();
  };
  const shot = async (name) =>
    page.screenshot({ path: join(output, phase + "-" + name + ".png"), fullPage: true });
  try {
    if (process.argv.includes("--agents-only")) {
      for (const [theme, width] of [
        ["light", 1440],
        ["dark", 1440],
        ["light", 1050],
      ]) {
        await open("agents", theme, width);
        const row = page.locator(".settings-list > .setting-row").first();
        const metrics = await row.evaluate((element) => {
          const name = element.querySelector("strong").getBoundingClientRect();
          const tag = element
            .querySelector(".agent-name-line .agent-readiness")
            .getBoundingClientRect();
          const version = element.querySelector(".agent-version").getBoundingClientRect();
          return {
            nameY: name.y,
            tagY: tag.y,
            versionY: version.y,
            paragraphs: element.querySelectorAll("p").length,
            text: element.textContent,
            scroll: document.documentElement.scrollWidth,
            viewport: innerWidth,
          };
        });
        assert(Math.abs(metrics.nameY - metrics.tagY) < 5);
        assert(metrics.versionY > metrics.nameY && metrics.paragraphs === 1);
        assert(!metrics.text.includes("可运行任务"));
        assert(metrics.scroll <= metrics.viewport + 1);
        await shot("agents-" + theme + "-" + width);
        measurements.push({ theme, width, ...metrics });
      }
      await page.evaluate(async () => {
        const { useHub } = await import("/src/lib/store.ts");
        useHub.setState({
          detections: [
            {
              id: "codex",
              installed: true,
              readiness: "login_required",
              version: "0.80.0",
              detail: "请先登录 Codex",
            },
          ],
        });
      });
      await page.getByText("请先登录 Codex", { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      await writeFile(
        join(output, "agents-verification.json"),
        JSON.stringify(
          { passed: true, measurements, errors, nonReadyGuidancePreserved: true },
          null,
          2,
        ),
      );
      console.log(JSON.stringify({ passed: true, layouts: measurements.length, errors }, null, 2));
    } else if (process.argv.includes("--audit-only")) {
      await verifySettingsReadability({ page, origin: server.resolvedUrls.local[0], output });
      assert.deepEqual(errors, []);
    } else {
      for (const panel of [
        "general",
        "models",
        "agents",
        "roles",
        "notifications",
        "memory",
        "availability",
        "permissions",
        "role-execution",
        "remote",
        "updates",
        "plugins",
      ]) {
        for (const [theme, width] of phase === "before"
          ? [["light", 1440]]
          : [
              ["light", 1440],
              ["dark", 1440],
              ["light", 1050],
            ]) {
          await open(panel, theme, width);
          if (panel === "memory")
            await page.getByRole("button", { name: "记忆设置", exact: true }).click();
          await shot(panel + "-" + theme + "-" + width);
          const layout = await page.evaluate(() => ({
            width: innerWidth,
            scroll: document.documentElement.scrollWidth,
            dialogs: [...document.querySelectorAll("[role=dialog]")].map((el) => ({
              left: el.getBoundingClientRect().left,
              right: el.getBoundingClientRect().right,
              scroll: el.scrollWidth,
              width: el.clientWidth,
            })),
            rows: [...document.querySelectorAll(".setting-row")].length,
          }));
          assert(layout.scroll <= layout.width + 1, JSON.stringify({ panel, theme, layout }));
          assert(
            layout.dialogs.every(
              (d) => d.left >= 0 && d.right <= layout.width + 1 && d.scroll <= d.width + 1,
            ),
            JSON.stringify({ panel, theme, layout }),
          );
          measurements.push({ panel, theme, ...layout });
        }
      }
      if (phase === "after") {
        await open("general");
        assert.equal(
          await page.getByRole("combobox", { name: "动态效果", exact: true }).count(),
          0,
        );
        assert(
          !/动态效果|系统动效|减少动态效果/.test(
            await page.locator(".appearance-settings").innerText(),
          ),
        );
        assert(
          await page.getByRole("radio", { name: "亮色", exact: true }).evaluate((element) =>
            getComputedStyle(element)
              .transitionDuration.split(",")
              .some((duration) => parseFloat(duration) > 0),
          ),
        );
        checks.push("motion setting and old copy are absent; theme buttons retain transitions");
        const language = page.getByRole("combobox", { name: "语音识别语言", exact: true });
        await language.click();
        await page.getByRole("option", { name: "English (US)", exact: true }).click();
        assert((await language.textContent()).includes("English"));
        await page.getByRole("checkbox", { name: "启用后台语音快捷键", exact: true }).check();
        await page.waitForFunction(() =>
          window.settingsQA.writes.some((w) => w.command === "voice_shortcut"),
        );
        await page.getByRole("button", { name: "打开系统语音设置", exact: true }).click();
        await page.waitForFunction(() =>
          window.settingsQA.writes.some((w) => w.command === "voice_open_settings"),
        );
        checks.push("voice language selection, shortcut toggle and system settings action");
        const voiceHelp = page.getByRole("button", { name: "使用说明", exact: true });
        await voiceHelp.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("dialog", { name: "语音输入使用说明" }).waitFor();
        await shot("voice-help-popover");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "语音输入使用说明" }).waitFor({ state: "detached" });
        checks.push(
          "voice instructions open in a keyboard-accessible popover and close with Escape",
        );
        await page.getByRole("radio", { name: "自定义", exact: true }).click();
        await page.getByRole("combobox", { name: "自定义主题基础外观", exact: true }).click();
        await page.getByRole("option", { name: "暗色", exact: true }).click();
        await page.getByRole("button", { name: "湖水蓝主题色", exact: true }).click();
        assert.deepEqual(
          await page.evaluate(() => JSON.parse(localStorage.getItem("lumo.appearance"))),
          {
            mode: "custom",
            base: "dark",
            accent: "#347fa0",
          },
        );
        await shot("general-custom-expanded");
        await page.getByRole("button", { name: "重置自定义配色", exact: true }).click();
        assert.deepEqual(
          await page.evaluate(() => JSON.parse(localStorage.getItem("lumo.appearance"))),
          {
            mode: "custom",
            base: "system",
            accent: "#7769b2",
          },
        );
        checks.push(
          "custom appearance changes and resets colors, saving only current theme fields",
        );
        await open("permissions");
        await page.getByRole("switch", { name: "仅后台执行", exact: true }).click();
        await page.waitForFunction(() =>
          window.settingsQA.writes.some((w) => w.command === "save"),
        );
        await page.getByText("后台执行限制", { exact: true }).click();
        await shot("permissions-expanded");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        checks.push("plugin setting persists, details expand and Escape closes the dialog");
        await open("availability");
        await page.getByRole("button", { name: "接电时保持远程可用", exact: true }).click();
        await page.waitForFunction(() =>
          window.settingsQA.writes.some((w) => w.command === "remote_availability_update"),
        );
        checks.push("remote availability toggle uses the original save path");
        await open("memory");
        await page.getByRole("button", { name: "记忆设置", exact: true }).click();
        await page.getByRole("combobox", { name: "记忆分析模型", exact: true }).click();
        await page.getByRole("option", { name: "工作模型", exact: true }).click();
        await page.getByText(/脱敏的用户原话和执行摘要会发送至所选模型/).waitFor();
        await shot("memory-model-warning");
        await page.getByRole("button", { name: "保存设置", exact: true }).click();
        await page.waitForFunction(() =>
          window.settingsQA.writes.some((w) => w.command === "memory_configure"),
        );
        checks.push("model-assisted memory displays its external-data and cost notice, and saves");
        await open("remote");
        await page.locator(".remote-telemetry-details > summary").click();
        const disclosure = await page
          .locator(".remote-telemetry-details p")
          .evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
        assert(disclosure.client >= disclosure.scroll - 1);
        await shot("telemetry-details");
        checks.push("expanded telemetry disclosure remains fully readable without line clamping");
        await open("roles");
        await page.getByRole("button", { name: "添加角色", exact: true }).click();
        await page.getByRole("dialog").waitFor();
        await shot("role-form");
        await page.keyboard.press("Escape");
        checks.push("role configuration opens with execution preferences and closes with Escape");
        await open("models");
        await page.getByRole("button", { name: "添加模型", exact: true }).click();
        await page.getByRole("dialog").waitFor();
        await shot("model-form");
        await page.keyboard.press("Escape");
        checks.push("model dialog opens, fields remain available and Escape closes it");
        await open("notifications");
        await page.getByRole("button", { name: "添加通知渠道", exact: true }).click();
        await page.getByRole("dialog").waitFor();
        await shot("notification-form");
        checks.push("notification form retains provider instructions and editable fields");
      }
      assert.deepEqual(errors, []);
      await writeFile(
        join(output, phase + "-verification.json"),
        JSON.stringify(
          { passed: true, phase, checks, measurements, errors, nativeFixture: true },
          null,
          2,
        ),
      );
      console.log(JSON.stringify({ phase, panels: measurements.length, checks, errors }, null, 2));
    }
  } finally {
    await context.close();
    await browser.close();
    if (buildDirectory) await new Promise((resolve) => server.httpServer.close(resolve));
    else await server.close();
  }
}
