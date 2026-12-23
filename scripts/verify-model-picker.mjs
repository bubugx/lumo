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
function App(){const[session,setSession]=useState(params.has('custom')?{profileId:'deepseek'}:params.has('legacy')?{reasoningEffort:params.has('astra')?'persistent':'max'}:{});window.__session=session;const protocol=params.get('agent')||'codex';return <div style={{padding:80,display:'flex',gap:40}}><ModelPicker agent={{id:protocol,name:protocol,protocol}} variant={params.has('form')?'form':'compact'} session={session} disabled={false} patch={data=>setSession(s=>({...s,...data}))}/></div>};createRoot(document.getElementById('root')).render(<App/>);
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
          bridge: "export const desktop=true;export const errorText=e=>String(e);",
          "agent-models":
            'export const modelCacheKey=()=>"qa";export const cachedModels=()=>window.__models;export const restoreModels=async()=>window.__models;export const discoverModels=async()=>window.__models;',
        };
        b.onResolve({ filter: /\/lib\/(store|bridge|agent-models)$/ }, (args) => ({
          path: args.path.split("/").pop(),
          namespace: "qa",
        }));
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
  assert.deepEqual(errors, []);
  console.log(
    "PASS Codex、Claude 和 ACP 思考深度、键盘与拖动调节、默认重置、表单选择、空模型列表、不支持的模型隐藏设置",
  );
} finally {
  await browser.close();
  server.close();
}
