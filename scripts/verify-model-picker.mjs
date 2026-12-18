import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, mkdtemp } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = await mkdtemp(join(tmpdir(), "lumo-model-picker-"));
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
window.__models=[{id:'sol',name:'6.1 Sol',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:['low','medium','high','max'].map(reasoningEffort=>({reasoningEffort}))},{id:'plain',name:'普通模型'}];
window.__state={agents:[],detections:[],workspaces:[],profiles:[{id:'deepseek',name:'Deepseek(1214)'}],providerInstances:[]};
const params=new URLSearchParams(location.search);if(params.has('empty'))window.__models=[];
function App(){const[session,setSession]=useState(params.has('custom')?{profileId:'deepseek'}:{});window.__session=session;const protocol=params.get('agent')||'codex';return <div style={{padding:80,display:'flex',gap:40}}><ModelPicker agent={{id:protocol,name:protocol,protocol}} variant={params.has('form')?'form':'compact'} session={session} disabled={false} patch={data=>setSession(s=>({...s,...data}))}/></div>};createRoot(document.getElementById('root')).render(<App/>);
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
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("button", { name: "选择思考深度", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "选择模型", exact: true }).count(), 0);
  await page.getByRole("slider", { name: "思考深度" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "high");
  const slider = page.getByRole("slider", { name: "思考深度" });
  const box = await slider.boundingBox();
  for (const [index, effort] of ["low", "medium", "high", "max"].entries()) {
    await page.mouse.click(box.x + 20 + ((box.width - 40) * index) / 3, box.y + box.height / 2);
    assert.equal(await page.evaluate(() => window.__session.reasoningEffort), effort);
  }
  await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 20 + (box.width - 40) * 0.4, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "medium");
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
  await page.getByRole("option", { name: "6.1 Sol", exact: true }).click();
  await page.getByRole("button", { name: "选择思考深度", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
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
  assert.deepEqual(errors, []);
  console.log(
    "PASS 原生与自定义模型思考深度、键盘与拖动调节、默认重置、表单选择、空模型列表、不支持的 Agent 隐藏设置",
  );
} finally {
  await browser.close();
  server.close();
}
