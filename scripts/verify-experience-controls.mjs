import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/canvas-label-archive-search-2026-11-13/experience-controls");
await mkdir(output, { recursive: true });
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{ModelPicker}from'./apps/desktop/src/components/ModelPicker';
import{ProjectGitInfo}from'./apps/desktop/src/components/ProjectGitInfo';
import{McpAuthorization}from'./apps/desktop/src/components/McpAuthorization';
import{RichEditor}from'./apps/desktop/src/components/RichEditor';
import './apps/desktop/src/theme.less';import './apps/desktop/src/styles.less';
function Harness(){const[session,setSession]=useState({id:'qa',profileId:'',nativeModel:undefined,reasoningEffort:undefined});const[path,setPath]=useState('/normal');const[value,setValue]=useState('');const[disabled,setDisabled]=useState(false);window.__setDisabled=setDisabled;window.__setSession=setSession;window.__setGit=setPath;window.__session=session;return <main style={{padding:30}}><ModelPicker agent={{id:'codex',name:'Codex',command:'codex',protocol:'codex'}} session={session} disabled={disabled} patch={data=>setSession(s=>({...s,...data}))}/><ProjectGitInfo cwd={path}/><section id="local"><McpAuthorization name="local" config={{command:'fixture'}}/></section><section id="public"><McpAuthorization name="public" config={{url:'https://public.example/mcp'}}/></section><section id="protected"><McpAuthorization name="protected" config={{url:'https://protected.example/mcp'}}/></section><div className="composer" style={{marginTop:350}}><RichEditor value={value} onChange={(v,ids)=>{setValue(v);window.__mentions=ids}} onSubmit={()=>{}} onFiles={()=>{}} placeholder="目录引用" findFiles={async q=>q.includes('docs')?[{id:'directory:/qa/docs',name:'docs/',kind:'directory'}]:[]}/></div></main>};createRoot(document.getElementById('root')).render(<Harness/>);
`,
  },
  bundle: true,
  alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  format: "esm",
  jsx: "automatic",
  outfile: resolve(output, "app.js"),
  plugins: [
    {
      name: "boundaries",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$|^\.\/store$/ }, () => ({
          path: "store",
          namespace: "qa",
        }));
        b.onResolve({ filter: /\/lib\/bridge$|^\.\/bridge$/ }, () => ({
          path: "bridge",
          namespace: "qa",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, ({ path }) => ({
          contents:
            path === "store"
              ? `const state={profiles:[],workspaces:[],agents:[],detections:[],providerInstances:[],page:'qa',activeSession:'qa'};export const useHub=selector=>selector?selector(state):state;`
              : `export const desktop=true;export const errorText=e=>e.message;window.__calls=[];export async function call(c,a){window.__calls.push({c,a});if(c==='discover_agent_models')return[{id:'model-a',name:'Model A',isDefault:true,supportedReasoningEfforts:['low','medium','high','xhigh','max','ultra'].map(reasoningEffort=>({reasoningEffort,description:'Extra high reasoning depth for complex problems with a very long explanation'})),defaultReasoningEffort:'high'},{id:'model-b',name:'Model B'}];if(c==='project_git_info')return a.cwd==='/none'?{repository:false}:{repository:true,branch:'main',...(a.cwd==='/linked'?{worktree:'feature'}:{})};if(c==='mcp_inspect'){if(a.server.name==='protected')throw Error('Authorization required');return{tools:1,toolList:[{name:'example'}]};}if(c==='mcp_connect')return{tools:1,toolList:[{name:'example'}]};return{};}`,
          loader: "js",
        }));
      },
    },
  ],
});
await writeFile(
  resolve(output, "index.html"),
  '<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
);
const server = createServer(async (req, res) => {
  try {
    const file = resolve(output, "." + (req.url === "/" ? "/index.html" : req.url));
    if (!file.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)],
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const trigger = page.getByRole("button", { name: "选择模型", exact: true });
  const depth = page.getByRole("combobox", { name: "选择思考深度", exact: true });
  await depth.waitFor().catch(async (error) => {
    console.error(
      "DIAGNOSTIC",
      errors,
      await page.locator("body").innerText(),
      await page.evaluate(() => window.__calls),
    );
    throw error;
  });
  assert.equal(await depth.innerText(), "思考 · 自动");
  assert.equal(
    await page.getByRole("button", { name: "重新读取模型列表", exact: true }).count(),
    0,
  );
  for (const width of [1280, 393, 320]) {
    await page.setViewportSize({ width, height: 852 });
    const modelBox = await trigger.boundingBox(),
      effortBox = await depth.boundingBox();
    assert.ok(Math.abs(modelBox.y - effortBox.y) < 1);
    assert.ok(effortBox.x + effortBox.width <= width);
    await depth.click();
    await page.getByRole("option", { name: "思考 · 超高", exact: true }).click();
    assert.equal(await page.evaluate(() => window.__session.reasoningEffort), "ultra");
    await depth.click();
    await page.getByRole("option", { name: "思考 · 自动", exact: true }).click();
    assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
    await trigger.click();
    const popup = page.getByRole("dialog", { name: "选择模型", exact: true });
    await popup.waitFor();
    const bounds = await popup.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const [id, label] of [
    ["low", "低"],
    ["medium", "中"],
    ["high", "高"],
    ["xhigh", "极高"],
    ["max", "最高"],
    ["ultra", "超高"],
  ]) {
    await depth.click();
    await page.getByRole("option", { name: "思考 · " + label, exact: true }).click();
    assert.equal(await page.evaluate(() => window.__session.reasoningEffort), id);
  }
  await page.evaluate(() =>
    window.__setSession((s) => ({ ...s, reasoningEffort: "future-depth" })),
  );
  await page.waitForFunction(() =>
    document.querySelector("[aria-label=选择思考深度]")?.textContent.includes("自定义"),
  );
  await depth.click();
  await page.getByRole("option", { name: "思考 · 自动", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
  await trigger.click();
  const popup = page.getByRole("dialog", { name: "选择模型", exact: true });
  await page.getByRole("textbox", { name: "搜索模型", exact: true }).fill("Model B");
  await page.getByRole("option", { name: "Model B", exact: true }).click();
  await popup.waitFor({ state: "hidden" });
  assert.equal(await depth.count(), 0);
  assert.equal(await page.evaluate(() => window.__session.nativeModel), "model-b");
  assert.equal(await page.evaluate(() => window.__session.reasoningEffort), undefined);
  await trigger.click();
  await page.getByRole("button", { name: "重新读取模型列表", exact: true }).click();
  await page.getByRole("option", { name: "自动 · Model A", exact: true }).click();
  await depth.waitFor();
  assert.equal(await page.evaluate(() => window.__session.nativeModel), undefined);
  await trigger.click();
  await popup.waitFor();
  await page.locator("main").click({ position: { x: 1100, y: 200 } });
  await popup.waitFor({ state: "hidden" });
  await trigger.click();
  await page.evaluate(() => window.__setDisabled(true));
  await popup.waitFor({ state: "hidden" });
  assert.equal(await trigger.isDisabled(), true);
  assert.equal(await depth.isDisabled(), true);
  await page.evaluate(() => window.__setDisabled(false));
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((s) => (document.documentElement.dataset.theme = s), scheme);
    await page.screenshot({ path: `work/deploy/screenshots/compact-model-${scheme}.png` });
  }
  await page.getByLabel("项目 Git 信息").getByText("main", { exact: true }).waitFor();
  assert.equal(await page.getByText(/worktree ·/).count(), 0);
  await page.evaluate(() => window.__setGit("/linked"));
  await page.getByText("worktree · feature", { exact: true }).waitFor();
  await page.evaluate(() => window.__setGit("/none"));
  await page.getByLabel("项目 Git 信息").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#local button,#public button").count(), 2);
  await page.locator("#protected button").filter({ hasText: "连接 / 授权" }).click();
  await page
    .locator("#protected button")
    .filter({ hasText: "连接 / 授权" })
    .waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() =>
      window.__calls.some((x) => x.c === "mcp_authorization_status" && x.a.server.name === "local"),
    ),
    false,
  );
  await page.locator(".tiptap").click();
  await page.keyboard.insertText("@docs");
  await page.getByText("docs/", { exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__mentions), ["directory:/qa/docs"]);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: "work/deploy/screenshots/experience-controls.png" });
  console.log(
    "PASS: Independent model and reasoning controls, auto/fixed models, future identifiers, stable single-line layout at 320/393/1280px, CLI-advertised reasoning depths and reset, outside/Escape dismissal; Git branch/conditional worktree; MCP authorization only when challenged; directory @ references",
  );
} finally {
  await browser.close();
  server.close();
}
