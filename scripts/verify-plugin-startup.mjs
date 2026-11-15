import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";

// Actual sandboxed PluginHost, delayed persistence/IPC adapters; no real user data.
const output = resolve(process.env.LUMO_PLUGIN_QA_OUTPUT || "work/plugin-startup");
await mkdir(output, { recursive: true });
const fixture = {
  id: "qa.startup",
  enabled: true,
  manifest: { name: "加载验收", permissions: ["storage", "session.read"] },
  panelHtml: '<div id="root"></div>',
  script: `(async()=>{await lumo.invoke('context.read');const values=await Promise.all(['a','b','c'].map(key=>lumo.invoke('storage.get',{key})));document.getElementById('root').innerHTML='<h1>数据已就绪</h1><p>'+values.join(',')+'</p>';})()`,
};
const realPlugins = await Promise.all(
  ["requirements", "knowledge-studio"].map(async (name) => ({
    id: "lumo." + name,
    enabled: true,
    manifest: JSON.parse(
      await readFile(`plugins/${name}/lumo.plugin.json`, "utf8"),
    ),
    panelHtml: await readFile(`plugins/${name}/panel.html`, "utf8"),
    script: await readFile(`plugins/${name}/index.js`, "utf8"),
  })),
);
await writeFile(
  resolve(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="bHVtby1zdGFydHVwLXFh"><meta name="lumo-plugin-style-nonce" content="bHVtby1zdGFydHVwLXFh"><link rel="stylesheet" href="host.css"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script src="host.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React from 'react';import {createRoot} from 'react-dom/client';import {create} from 'zustand';
import {PluginHost} from './apps/desktop/src/components/PluginHost';import './apps/desktop/src/styles.css';import './apps/desktop/src/theme.css';
const fixtures=${JSON.stringify([fixture, ...realPlugins])};window.__stats={saves:0,calls:[],requests:[],delay:500,saveDelay:400,failSave:false};
window.__hub=create(()=>({plugins:fixtures,sessions:[],roles:[],workspaces:[],activeSession:'',activeWorkspace:'',page:'plugin',notify:()=>{},save:async()=>{window.__stats.saves++;await new Promise(r=>setTimeout(r,window.__stats.saveDelay));if(window.__stats.failSave)throw Error('保存暂时不可用');}}));
window.__choose=(index,script)=>{const plugin={...fixtures[index],...(script?{script}: {})};window.__hub.setState({plugins:[plugin]});createRootOnce.render(<PluginHost key={index+':'+plugin.script.length} plugin={plugin}/>);};
const createRootOnce=createRoot(document.getElementById('root'));window.__choose(0);
`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "host.js"),
  plugins: [
    {
      name: "startup-adapters",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({
          path: "store",
          namespace: "qa",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>window.__hub(s);useHub.getState=()=>window.__hub.getState();useHub.subscribe=(...args)=>window.__hub.subscribe(...args);",
          loader: "js",
        }));
        b.onResolve({ filter: /\/lib\/bridge$/ }, () => ({
          path: "bridge",
          namespace: "qa-bridge",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa-bridge" }, () => ({
          contents: `export const desktop=false;export const errorText=e=>e.message||String(e);export async function call(command,args){const s=window.__stats;s.calls.push(command);s.requests.push({command,args,time:performance.now()});await new Promise(r=>setTimeout(r,s.delay));if(command==='plugin_storage')return args.key==='notes'?[]:args.key==='note-draft'?null:args.key;if(command==='plugin_knowledge')return [{id:'k',name:'验收知识资料',content:'{}'}];if(command==='plugin_requirements'){switch(args.action){case 'bound':return {requirement:null,requirements:[]};case 'list':return {items:[{id:'r',number:'REQ-1',title:'验收需求',status:'draft',priority:'normal',associations:{sessionIds:[],projectIds:[]},updatedAt:Date.now()}],states:[],total:1};case 'targets':return {sessions:[],projects:[]};case 'groups':return {groups:[]};}}throw Error('Unexpected command '+command);}`,
          loader: "js",
        }));
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    let path = resolve(
      output,
      "." + new URL(req.url, "http://localhost").pathname,
    );
    if (path === output) path += "/index.html";
    if (!path.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[
        extname(path)
      ] || "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await (
  process.env.LUMO_QA_WEBKIT === "1" ? webkit : chromium
).launch({
  headless: true,
  ...(process.env.LUMO_QA_WEBKIT === "1" ? {} : { channel: "chrome" }),
});
const results = [];
let page;
try {
  page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => {
    if (!e.message.includes("模拟插件启动异常")) errors.push(e.message);
  });
  await page.goto("http://127.0.0.1:" + server.address().port);
  const frame = page.frameLocator("iframe");
  await page.getByText("正在读取插件数据…", { exact: true }).waitFor();
  assert.equal(
    await frame.getByRole("heading", { name: "数据已就绪" }).count(),
    0,
  );
  await page.screenshot({ path: resolve(output, "loading-data.png") });
  await frame.getByRole("heading", { name: "数据已就绪" }).waitFor();
  await page.locator(".plugin-runtime-loading").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__stats.saves), 0);
  assert.equal(await page.evaluate(() => window.__stats.calls.length), 3);
  await frame
    .locator("body")
    .evaluate(() => lumo.invoke("storage.get", { key: "later" }));
  assert.equal(await page.evaluate(() => window.__stats.saves), 0);
  await page.evaluate(() =>
    window.__hub.setState({ activeSession: "new-session" }),
  );
  await frame
    .locator("body")
    .evaluate(() => lumo.invoke("storage.get", { key: "new-state" }));
  assert.equal(await page.evaluate(() => window.__stats.saves), 0);
  results.push("插件读取使用原生授权和实时权限检查，不等待全量历史保存");
  await page.evaluate(() => {
    window.__stats.failSave = true;
    window.__choose(
      0,
      "lumo.invoke('storage.set',{key:'failure',value:'write'}).catch(e=>{document.getElementById('root').textContent=e.message})",
    );
  });
  await frame.getByText("保存暂时不可用", { exact: true }).waitFor();
  await page.locator(".plugin-runtime-loading").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__stats.calls.length), 5);
  results.push("保存失败阻止原生请求，插件可显示错误而非白屏");
  await page.evaluate(() => {
    window.__stats.failSave = false;
    window.__stats.delay = 100;
    window.__choose(0, "throw Error('模拟插件启动异常')");
  });
  await page
    .getByRole("alert")
    .getByText(/模拟插件启动异常/)
    .waitFor();
  await page.getByRole("button", { name: "重新加载插件" }).click();
  await page
    .getByRole("alert")
    .getByText(/模拟插件启动异常/)
    .waitFor();
  results.push("启动脚本异常显示错误并可重新加载");
  await page.evaluate(() => {
    window.__stats.saves = 0;
    window.__stats.requests = [];
    window.__choose(
      0,
      "(async()=>{await lumo.invoke('context.read');document.getElementById('root').textContent='本地上下文就绪';})()",
    );
  });
  await frame.getByText("本地上下文就绪", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__stats.saves), 0);
  results.push("纯本地上下文读取不等待磁盘");
  for (const index of [1, 2]) {
    await page.evaluate((i) => {
      window.__stats.saves = 0;
      window.__stats.requests = [];
      window.__stats.delay = 300;
      window.__choose(i);
    }, index);
    await page.getByText("正在读取插件数据…", { exact: true }).waitFor();
    assert.equal(
      await page.locator(".plugin-runtime-loading").isVisible(),
      true,
    );
    await frame
      .getByText(index === 1 ? "验收需求" : "验收知识资料", { exact: true })
      .first()
      .waitFor();
    await page.locator(".plugin-runtime-loading").waitFor({ state: "hidden" });
    const stats = await page.evaluate(() => ({
      saves: window.__stats.saves,
      requests: window.__stats.requests,
    }));
    assert.equal(stats.saves, 0);
    const reads = stats.requests.filter((r) =>
      index === 1
        ? r.command === "plugin_requirements"
        : r.command === "plugin_knowledge" || r.command === "plugin_storage",
    );
    assert.equal(reads.length, index === 1 ? 4 : 3);
    assert.ok(
      Math.max(...reads.map((r) => r.time)) -
        Math.min(...reads.map((r) => r.time)) <
        250,
      "Initial reads should start in parallel",
    );
    await page.screenshot({
      path: resolve(
        output,
        index === 1 ? "requirements-ready.png" : "knowledge-ready.png",
      ),
    });
    if (index === 1) {
      for (const [width, ratio] of [
        [1920, 0.8],
        [2560, 1600 / 2560],
        [1440, 0.8],
        [1439, 1],
        [1100, 1],
        [620, 1],
      ]) {
        await page.setViewportSize({ width, height: 760 });
        const layout = await frame.locator(".hub-content").evaluate((el) => {
          const box = el.getBoundingClientRect();
          return {
            width: box.width,
            left: box.left,
            parent: el.parentElement.clientWidth,
          };
        });
        assert.ok(
          Math.abs(layout.width / layout.parent - ratio) < 0.01,
          "需求管理内容区宽度应适应容器",
        );
        assert.ok(
          Math.abs(layout.left - (layout.parent - layout.width) / 2) < 2,
          "需求管理内容区应居中",
        );
        await page.screenshot({
          path: resolve(output, `requirements-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1100, height: 760 });
    }
    results.push(
      (index === 1 ? "需求空间" : "知识空间") +
        "真实构建面板首次读取并行，加载提示持续至数据可见",
    );
  }
  assert.deepEqual(errors, []);
  for (const line of results) console.log("PASS", line);
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify(
      {
        adapter:
          "delayed persistence/IPC; actual PluginHost and plugin bundles",
        engine: process.env.LUMO_QA_WEBKIT === "1" ? "webkit" : "chromium",
        results,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(await page?.locator("body").innerText());
  await page?.screenshot({ path: resolve(output, "failure.png") });
  throw error;
} finally {
  await browser.close();
  server.close();
}
