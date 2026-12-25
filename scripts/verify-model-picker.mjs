import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, mkdtemp } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = await mkdtemp(join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-model-picker-"));
const screenshots = process.env.LUMO_MODEL_PICKER_SCREENSHOTS || output;
await mkdir(screenshots, { recursive: true });
await writeFile(
  resolve(output, "index.html"),
  '<meta charset="utf-8"><link rel="stylesheet" href="host.css"><div id="root"></div><script src="host.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{ModelPicker}from'./apps/desktop/src/components/ModelPicker';import './apps/desktop/src/styles.less';import './apps/desktop/src/theme.less';
import{invalidateModelCatalogs}from'./apps/desktop/src/lib/agent-models';
window.__invalidateModelCatalogs=invalidateModelCatalogs;
const params=new URLSearchParams(location.search);
const codexEfforts=['low','medium','high','xhigh','max','ultra'];
window.__models=[
  {id:'gpt-6.2-sol',name:'GPT-6.2-Sol',isDefault:!params.has('astra'),defaultReasoningEffort:'medium',supportedReasoningEfforts:codexEfforts.map(reasoningEffort=>({reasoningEffort}))},
  {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',isDefault:params.has('astra'),defaultReasoningEffort:'low',supportedReasoningEfforts:[...codexEfforts,'persistent'].map(reasoningEffort=>({reasoningEffort}))},
  {id:'plain',name:'普通模型'},
];
window.__state={agents:[],detections:[],workspaces:[],profiles:[{id:'deepseek',name:'Deepseek(1214)'}],providerInstances:[]};
if(params.has('empty'))window.__models=[];
if(params.get('agent')==='claude'&&!params.has('custom'))window.__models=[
  {id:'sonnet',name:'Claude Sonnet',isDefault:true,supportedReasoningEfforts:['low','high','max'].map(reasoningEffort=>({reasoningEffort}))},
  {id:'plain',name:'普通模型'},
];
if(params.get('agent')==='acp')window.__models=[
  {id:'fixture',name:'ACP 模型',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'extra.high',label:'Extra High'}]},
];
if(params.get('agent')==='cursor')window.__models=[
  {id:'grok-4.7-low',name:'Grok 4.7 Low',supportedReasoningEfforts:[{reasoningEffort:'low'}]},
  {id:'grok-4.7-xhigh',name:'Grok 4.7 Extra High'},
];
window.__modelRequests=0;
window.__readModels=async()=>{window.__modelRequests++;if(params.has('fail'))throw Error('fixture discovery failed');if(params.has('hold'))return new Promise(resolve=>{window.__finishModelRequest=resolve});return window.__models};
function App(){const[session,setSession]=useState(params.has('custom')?{profileId:'deepseek'}:params.has('legacy')?{reasoningEffort:params.has('astra')?'persistent':'max'}:{});window.__session=session;const id=params.get('agent')||'codex';const fixture=['astra','empty','cache-test',...(id==='claude'?['custom']:[])].filter(flag=>params.has(flag)).join(',');const source=params.has('remote')?{agentId:id,catalog:{models:window.__models,profiles:[],allowReasoning:true,loading:false,error:'',refresh:()=>{}}}:{agent:{id,name:id,protocol:id==='cursor'?'acp':id,env:{FIXTURE:fixture}}};return <div style={{padding:80,display:'flex',gap:40}}><ModelPicker {...source} variant={params.has('form')?'form':'compact'} session={session} disabled={false} patch={data=>setSession(s=>({...s,...data}))}/></div>};createRoot(document.getElementById('root')).render(<App/>);
`,
  },
  alias: {
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
  },
  bundle: true,
  define: { "import.meta.env": "{}" },
  format: "iife",
  outfile: resolve(output, "host.js"),
  plugins: [
    {
      name: "adapters",
      setup(b) {
        const mocks = {
          store: "export const useHub=()=>window.__state;",
          bridge:
            "export const desktop=true;export const errorText=e=>String(e);export const call=()=>window.__readModels();",
        };
        b.onResolve({ filter: /\/lib\/(store|bridge)$/ }, (args) => ({
          path: args.path.split("/").pop(),
          namespace: "qa",
        }));
        b.onResolve({ filter: /^\.\/bridge$/ }, (args) => {
          if (args.importer.endsWith("/lib/agent-models.ts"))
            return { path: "bridge", namespace: "qa" };
        });
        b.onLoad({ filter: /.*/, namespace: "qa" }, (args) => ({
          contents: mocks[args.path],
          loader: "js",
        }));
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    let path = resolve(output, "." + new URL(req.url, "http://localhost").pathname);
    if (path === output) path += "/index.html";
    if (!path.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(path)] ||
        "text/plain",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(20000);
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "选择模型", exact: true }).count(), 0);
  await page.getByRole("slider", { name: "思考深度" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "high");
  const slider = page.getByRole("slider", { name: "思考深度" });
  const box = await slider.boundingBox();
  const solEfforts = ["low", "medium", "high", "xhigh", "ultra"];
  assert.equal(await slider.getAttribute("max"), "4");
  assert.equal(await page.locator(".model-effort-dot").count(), solEfforts.length);
  for (const [index, effort] of solEfforts.entries()) {
    await page.mouse.click(
      box.x + 20 + ((box.width - 40) * index) / (solEfforts.length - 1),
      box.y + box.height / 2,
    );
    assert.equal(await page.evaluate(() => window.__session.reasoningEffort), effort);
  }
  const ultraPanel = page.getByRole("dialog", { name: "思考深度与模型" });
  const ultraTrigger = page.getByRole("button", { name: "选择思考深度", exact: true });
  assert.equal(await slider.getAttribute("aria-valuetext"), "Ultra");
  assert.equal(await ultraPanel.locator(".model-effort-value").innerText(), "Ultra");
  assert.equal(await ultraTrigger.locator(".model-effort-ultra").innerText(), "Ultra");
  assert.match(
    await ultraPanel
      .locator(".model-effort-fill")
      .evaluate((el) => getComputedStyle(el).backgroundImage),
    /radial-gradient.*linear-gradient/,
  );
  await slider.blur();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    const [popup, trigger] = await Promise.all([
      ultraPanel.boundingBox(),
      ultraTrigger.boundingBox(),
    ]);
    const x = Math.max(0, Math.min(popup.x, trigger.x) - 16);
    const y = Math.max(0, Math.min(popup.y, trigger.y) - 16);
    const width = Math.max(popup.x + popup.width, trigger.x + trigger.width) + 16 - x;
    const height = Math.max(popup.y + popup.height, trigger.y + trigger.height) + 16 - y;
    await page.screenshot({
      path: resolve(screenshots, `ultra-${theme}.png`),
      clip: { x, y, width, height },
    });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 20 + (box.width - 40) * 0.4, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "high");
  assert.equal(await page.locator(".model-effort-panel[data-ultra]").count(), 0);
  await page.locator(".model-effort-value").click();
  await page.screenshot({ path: resolve(screenshots, "effort.png") });
  await page.getByRole("button", { name: "恢复默认思考深度" }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
  await page.getByRole("button", { name: "切换模型", exact: true }).click();
  await page.getByRole("button", { name: "返回思考深度" }).click();
  await page.getByRole("slider", { name: "思考深度" }).waitFor();
  await page.getByRole("button", { name: "切换模型", exact: true }).click();
  await page.getByRole("option", { name: "普通模型", exact: true }).click();
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  assert.equal(await page.getByRole("slider", { name: "思考深度" }).getAttribute("max"), "3");
  await page.getByRole("button", { name: "切换模型", exact: true }).click();
  await page.getByRole("option", { name: "Deepseek(1214)", exact: true }).click();
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "切换模型" }).innerText(), "Deepseek(1214)");
  await page.getByRole("slider", { name: "思考深度" }).focus();
  await page.keyboard.press("End");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "xhigh");
  assert.equal(await page.evaluate(() => window.__session.profileId), "deepseek");
  await page.screenshot({ path: resolve(screenshots, "custom-model-reasoning.png") });
  await page.getByRole("button", { name: "恢复默认思考深度" }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
  await page.getByRole("button", { name: "切换模型", exact: true }).click();
  await page.getByRole("option", { name: "GPT-6.2-Sol", exact: true }).click();
  await page.getByRole("button", { name: "选择思考深度", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?legacy");
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  assert.equal(await slider.getAttribute("aria-valuetext"), "最高");
  assert.equal(await slider.inputValue(), "3");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "max");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "ultra");
  await page.goto("http://127.0.0.1:" + server.address().port + "/?form&legacy");
  await page.getByRole("combobox", { name: "选择思考深度" }).click();
  assert.equal(await page.getByRole("option", { name: "最高（已保存）" }).isDisabled(), true);
  await page.getByRole("option", { name: "Ultra", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "ultra");
  await page.goto("http://127.0.0.1:" + server.address().port + "/?form&custom");
  await page.getByRole("combobox", { name: "选择思考深度" }).click();
  await page.getByRole("option", { name: "高", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "high");
  await page.goto("http://127.0.0.1:" + server.address().port + "/?custom&empty");
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  await page.getByRole("slider", { name: "思考深度" }).focus();
  await page.keyboard.press("End");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "xhigh");
  await page.goto("http://127.0.0.1:" + server.address().port + "/?agent=claude&custom");
  await page.getByRole("button", { name: "选择模型", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "选择思考深度", exact: true }).count(), 0);

  await page.goto("http://127.0.0.1:" + server.address().port + "/?agent=claude&form");
  await page.getByRole("combobox", { name: "选择思考深度" }).click();
  await page.getByRole("option", { name: "最高", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "max");
  await page.getByRole("button", { name: "选择模型", exact: true }).click();
  await page.getByRole("option", { name: "普通模型", exact: true }).click();
  assert.equal(await page.getByRole("combobox", { name: "选择思考深度" }).count(), 0);
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);

  await page.goto("http://127.0.0.1:" + server.address().port + "/?agent=acp");
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  await page.getByRole("button", { name: "Extra High", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "extra.high");

  for (const mode of ["", "&form&remote"]) {
    await page.goto("http://127.0.0.1:" + server.address().port + "/?agent=cursor&legacy" + mode);
    const modelTrigger = page.getByRole("button", { name: "选择模型", exact: true });
    const effortControls = page.getByLabel("选择思考深度", { exact: true });
    await modelTrigger.click();
    await page.getByRole("option", { name: "Grok 4.7 Low", exact: true }).click();
    assert.equal(await effortControls.count(), 0);
    await modelTrigger.click();
    await page.getByRole("option", { name: "Grok 4.7 Extra High", exact: true }).click();
    assert.equal(await modelTrigger.innerText(), "Grok 4.7 Extra High");
    assert.deepEqual(await page.evaluate(() => window.__session), {
      profileId: "",
      nativeModel: "grok-4.7-xhigh",
      nativeIds: {},
      reasoningEffort: undefined,
    });
    assert.equal(await effortControls.count(), 0);
  }

  await page.goto("http://127.0.0.1:" + server.address().port + "/?astra");
  await ultraTrigger.click();
  await slider.waitFor();
  assert.equal(await slider.getAttribute("max"), "5");
  await slider.press("End");
  assert.equal(await slider.getAttribute("aria-valuetext"), "Ultra");
  await slider.press("ArrowLeft");
  assert.equal(await slider.inputValue(), "4");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "max");
  await slider.press("ArrowRight");
  await slider.press("ArrowRight");
  assert.equal(await slider.inputValue(), "5");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "ultra");
  await slider.blur();
  await ultraPanel.screenshot({ path: resolve(screenshots, "astra-ultra.png") });

  await page.goto("http://127.0.0.1:" + server.address().port + "/?astra&legacy");
  await ultraTrigger.click();
  assert.equal(await slider.getAttribute("aria-valuetext"), "持续执行");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "persistent");
  await slider.press("End");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "ultra");

  await page.goto("http://127.0.0.1:" + server.address().port + "/?astra&form&legacy");
  const effortSelect = page.getByRole("combobox", { name: "选择思考深度" });
  await effortSelect.click();
  assert.equal(await page.getByRole("option", { name: "持续执行（已保存）" }).isDisabled(), true);
  assert.equal(await page.getByRole("option").last().innerText(), "Ultra");
  await page.getByRole("option", { name: "Ultra", exact: true }).click();
  await effortSelect.click();
  assert.equal(await page.getByRole("option", { name: /持续执行|自定义/ }).count(), 0);

  const cacheUrl = "http://127.0.0.1:" + server.address().port + "/?agent=cursor&cache-test";
  const modelTrigger = page.getByRole("button", { name: "选择模型", exact: true });
  const savedOption = page.getByRole("option", { name: "Grok 4.7 Low", exact: true });
  const updatedOption = page.getByRole("option", { name: "Grok 4.7 Updated", exact: true });
  const refresh = page.getByRole("button", { name: "重新读取模型列表" });
  await page.goto(cacheUrl);
  await modelTrigger.click();
  await savedOption.waitFor();
  await page.waitForFunction(() =>
    localStorage.getItem("lumo.agent-model-catalogs.v1")?.includes("grok-4.7-low"),
  );
  await page.goto(cacheUrl + "&hold");
  await page.waitForFunction(() => !!window.__finishModelRequest);
  await modelTrigger.click();
  await savedOption.waitFor();
  assert.equal(await refresh.isEnabled(), true);
  assert.equal(await page.getByLabel("正在读取模型").count(), 0);
  await page.evaluate(() =>
    window.__finishModelRequest([{ id: "grok-4.7-updated", name: "Grok 4.7 Updated" }]),
  );
  await updatedOption.waitFor();
  await savedOption.waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    localStorage.getItem("lumo.agent-model-catalogs.v1")?.includes("grok-4.7-updated"),
  );
  await page.goto(cacheUrl + "&fail");
  await page.waitForFunction(() => window.__modelRequests === 1);
  await modelTrigger.click();
  await updatedOption.waitFor();
  const refreshError = page.getByText("fixture discovery failed", { exact: false });
  assert.equal(await refreshError.count(), 0);
  await refresh.click();
  await refreshError.waitFor();
  assert.equal(await updatedOption.isVisible(), true);
  await updatedOption.click();
  assert.equal(await modelTrigger.innerText(), "Grok 4.7 Updated");
  console.log("PASS 重启后先显示缓存，后台成功时替换列表，失败时仍可选择缓存模型");

  await page.goto("http://127.0.0.1:" + server.address().port + "/?agent=claude&form");
  await modelTrigger.click();
  const previousAccount = page.getByRole("option", { name: "Claude Sonnet", exact: true });
  await previousAccount.waitFor();
  await page.keyboard.press("Escape");
  await previousAccount.waitFor({ state: "detached" });
  await page.evaluate(() => {
    window.__models = [{ id: "other-account", name: "新账号模型" }];
    window.__invalidateModelCatalogs();
  });
  await modelTrigger.click();
  await page.getByRole("option", { name: "新账号模型", exact: true }).waitFor();
  assert.equal(await previousAccount.count(), 0);
  assert.equal(await page.evaluate(() => window.__modelRequests), 2);
  console.log("PASS 检查账号后重新打开模型列表，自动读取当前账号的模型");

  assert.deepEqual(errors, []);
  console.log(
    "PASS Cursor 直接选择模型版本，Codex、Claude 和其他 ACP Agent 的思考深度、键盘与拖动调节、默认重置和表单选择",
  );
} finally {
  await browser.close();
  server.close();
}
