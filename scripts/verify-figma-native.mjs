// Native integration acceptance: real packaged plugin, WebKit, permissions,
// persistent storage, scoped references and MCP tool access. Figma design responses are fixtures;
// native HTTP behavior is covered separately in figma.rs transport tests.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { build } from "./lib/build-frontend.mjs";
import { x as extract } from "tar";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const output = resolve("work/deploy/figma-native");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "lumo-figma-qa-"));
const identifier = "studio.lumo.qa.figma-" + Date.now();
const dataRoot = join(homedir(), ".lumo/instances", identifier);
await extract({
  file: resolve(process.env.LUMO_FIGMA_PACKAGE || "work/lumo-app-figma-0.1.1.tgz"),
  cwd: temp,
});
const manifest = JSON.parse(await readFile(join(temp, "package/lumo.plugin.json"), "utf8"));
assert.ok(manifest.contributes.tool);
assert.ok(!manifest.contributes.sidebar, "设计稿只应贡献右侧工具入口");
assert.equal(manifest.contributes.agentTools.length, 3);
assert.ok(!manifest.runtime);
let finish;
const result = new Promise((done) => (finish = done));
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/result") finish(JSON.parse(body));
  else console.log("PROGRESS", body);
  res.end("ok");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const image = new PNG({ width: 16, height: 16 });
image.data.fill(255);
const png = PNG.sync.write(image).toString("base64");
const node = {
  id: "1:2",
  name: "任务卡片",
  type: "FRAME",
  absoluteBoundingBox: { x: 0, y: 0, width: 360, height: 160 },
  layoutMode: "VERTICAL",
  itemSpacing: 8,
  children: [
    {
      id: "1:3",
      name: "标题",
      type: "TEXT",
      characters: "今天的计划",
      style: { fontFamily: "Inter", fontSize: 16 },
    },
  ],
};
const file = {
  name: "原生验收设计",
  version: "qa-v1",
  document: {
    id: "0:0",
    type: "DOCUMENT",
    children: [
      {
        id: "0:1",
        name: "应用界面",
        type: "CANVAS",
        children: [{ id: "1:2", name: "任务卡片", type: "FRAME" }],
      },
    ],
  },
};
const frameQA = `;(${async function () {
  const wait = async (predicate, label) => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error("界面等待超时：" + label + "；" + document.body.innerText.slice(0, 1500));
  };
  try {
    await wait(() => document.querySelector("#settings"), "初始化");
    const input = (id, value) => {
      const node = document.getElementById(id);
      Object.getOwnPropertyDescriptor(
        node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype,
        "value",
      ).set.call(node, value);
      node.dispatchEvent(new Event("input", { bubbles: true }));
    };
    document.getElementById("settings").click();
    await wait(
      () => document.getElementById("token") && !document.getElementById("token").disabled,
      "令牌弹窗",
    );
    input("token", "qa-local-fixture-token");
    await new Promise((r) => setTimeout(r, 30));
    document.getElementById("connect-form").requestSubmit();
    await wait(() => !document.getElementById("token-dialog"), "连接");

    document.getElementById("add-design").click();
    await wait(() => document.getElementById("design-url"), "添加弹窗");
    input(
      "design-url",
      "https://www.figma.com/design/LumoFixtureDesignFile01?node-id=1-2&t=private-tracking",
    );
    await new Promise((r) => setTimeout(r, 30));
    document.getElementById("source-form").requestSubmit();
    await wait(
      () =>
        document.querySelector(".preview img") && !document.getElementById("add-context").disabled,
      "设计预览",
    );
    const mark = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "标注交互",
    );
    mark.click();
    await wait(() => document.querySelector(".preview img")?.naturalWidth > 0, "标注画布图片加载");
    const image = document.querySelector(".preview img"),
      rect = image.getBoundingClientRect();
    if (getComputedStyle(document.querySelector(".layout")).display !== "grid")
      throw Error("原生插件样式未加载");
    const wrap = image.parentElement.getBoundingClientRect();
    parent.postMessage(
      {
        figmaQAGeometry: {
          image: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          wrap: { x: wrap.x, y: wrap.y, width: wrap.width, height: wrap.height },
        },
      },
      "*",
    );
    image.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        clientX: rect.x + rect.width * 0.25,
        clientY: rect.y + rect.height * 0.5,
      }),
    );
    await wait(() => document.getElementById("annotation-dialog"), "定位标注");
    input("target", "详情页面");
    input("description", "点击进入详情，返回保留勾选状态");
    await new Promise((r) => setTimeout(r, 30));
    document.getElementById("annotation-form").requestSubmit();
    await wait(
      () => !document.getElementById("annotation-dialog") && document.querySelector(".pin"),
      "保存交互标注",
    );
    document.getElementById("add-context").click();
    await wait(
      () =>
        document.getElementById("notice").classList.contains("error") ||
        document.getElementById("notice").textContent.includes("已添加"),
      "添加草稿",
    );
    if (document.getElementById("notice").classList.contains("error"))
      throw Error(document.getElementById("notice").textContent);
  } catch (e) {
    parent.postMessage({ figmaQAError: String(e) }, "*");
  }
}.toString()})();`;
await writeFile(
  join(output, "index.html"),
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="__TAURI_SCRIPT_NONCE__"><meta name="lumo-plugin-style-nonce" content="__TAURI_STYLE_NONCE__"><link rel="stylesheet" href="test.css"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import{initial}from'./apps/desktop/src/lib/hub-defaults';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
(async()=>{const original=window.__TAURI_INTERNALS__.invoke;const invoke=(...args)=>original(...args);const checks=[];const assert=(v,msg)=>{if(!v)throw Error(msg);};const report=body=>fetch(${JSON.stringify(endpoint + "/result")},{method:'POST',body:JSON.stringify(body)});
try{
const plugin=await invoke('install_plugin',{directory:${JSON.stringify(join(temp, "package"))}});plugin.enabled=true;
const state={...initial,notify:()=>{},plugins:[plugin],activeSession:'figma-qa',sessions:[{id:'figma-qa',name:'设计验收',created:Date.now(),agentId:'codex',messages:[],status:'idle'}]};window.__qaState=state;state.update=patch=>Object.assign(state,patch);state.save=async()=>invoke('save_state',{snapshot:state});await state.save();
const nativeStatus=await invoke('plugin_figma',{pluginId:plugin.id,action:'status',args:{}});assert(nativeStatus.connected===false,'新安装连接状态错误');checks.push('真实安装 npm 打包产物，原生状态接口可用');
plugin.enabled=false;await state.save();let denied=false;try{await invoke('plugin_figma',{pluginId:plugin.id,action:'status',args:{}});}catch(e){denied=true;}assert(denied,'停用插件仍可访问');
plugin.enabled=true;const permissions=plugin.manifest.permissions;plugin.manifest.permissions=['storage'];await state.save();denied=false;try{await invoke('plugin_figma',{pluginId:plugin.id,action:'status',args:{}});}catch(e){denied=true;}assert(denied,'缺少读取权限仍可访问');plugin.manifest.permissions=permissions;await state.save();checks.push('原生接口拒绝停用插件及缺少 figma.read 的插件');
let invalid=false;try{await invoke('plugin_figma',{pluginId:plugin.id,action:'connect',args:{token:'x'}});}catch(e){invalid=String(e).includes('有效');}assert(invalid,'无效令牌未拒绝');checks.push('无效令牌返回中文说明');
let connected=false;const designFile=${JSON.stringify(file)},designNode=${JSON.stringify(node)};
window.__figmaQAInvoke=async(command,args,options)=>{if(command==='plugin_figma'){
 if(args.action==='credential')return{token:connected?'qa-local-fixture-token':''};
 if(args.action==='status')return{connected,name:connected?'验收设计师':null};
 if(args.action==='connect'){assert(args.args.token==='qa-local-fixture-token','意外凭据');connected=true;return{connected:true,name:'验收设计师'};}
 if(args.action==='file')return designFile;
 if(args.action==='nodes')return{version:'qa-v1',nodes:{'1:2':{document:designNode,styles:{body:{name:'正文'}},components:{c:{name:'任务组件'}}}}};
 if(args.action==='render')return{data:${JSON.stringify(png)},mime:'image/png',nodeId:'1:2',format:'png'};
 if(args.action==='renders')return{images:Object.fromEntries(args.args.ids.map(id=>[id,{data:${JSON.stringify(png)},mime:'image/png',nodeId:id,format:'png'}]))};
}return original(command,args,options);};
window.addEventListener('message',e=>{if(e.data?.figmaQAError)void report({passed:false,error:e.data.figmaQAError});});
window.addEventListener('message',e=>{if(e.data?.figmaQAGeometry)void fetch(${JSON.stringify(endpoint + "/progress")},{method:'POST',body:JSON.stringify(e.data.figmaQAGeometry)});});
window.addEventListener('lumo:compose',async e=>{try{
 const d=e.detail;assert(d.sessionId==='figma-qa'&&d.mode==='append','草稿会话或追加模式错误');assert(d.attachments.length===0,'设计数据不应提前注入附件');assert(d.text.includes('任务卡片')&&d.text.includes('设计引用'),'设计引用缺失');assert(!d.text.includes('今天的计划')&&!d.text.includes('点击进入详情'),'完整设计内容或标注提前注入');
 const config=await invoke('plugin_storage',{pluginId:plugin.id,key:'designs',write:false,value:null});assert(config.items[0].url.includes('LumoFixtureDesignFile01')&&!config.items[0].url.includes('private-tracking'),'保存链接错误');assert(!JSON.stringify(config).includes('qa-local-fixture-token'),'令牌进入存储');
 const grant=state.sessions[0].pluginContexts[0];assert(grant.scope.nodeId==='1:2','会话授权节点错误');assert(!JSON.stringify(grant).includes('qa-local-fixture-token'),'令牌进入会话');
 checks.push('真实 WebKit 沙箱完成令牌弹窗、多栏设计展示与 PNG 预览');checks.push('设计列表及画布交互标注通过原生存储持久化，不含令牌或追踪参数');checks.push('composer.write 仅追加范围引用，不附加 JSON、截图或原始设计上下文');
 await report({passed:true,checks,draft:d,grant,boundaries:'Packaged plugin + real macOS WebKit, native install/authorization/storage and actual MCP subprocess. Figma design responses are fixtures; no authenticated live design is claimed.'});
}catch(e){await report({passed:false,error:String(e)});}});
createRoot(document.getElementById('root')).render(<div style={{height:'100%',width:'100%'}}><PluginHost plugin={{...plugin,script:plugin.script+${JSON.stringify(frameQA)}}}/></div>);
}catch(e){await report({passed:false,error:String(e)});}})();`,
  },
  bundle: true,
  format: "iife",
  outfile: join(output, "test.js"),
  plugins: [
    {
      name: "qa-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/bridge$/ }, () => ({
          path: "bridge",
          namespace: "qa-bridge",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa-bridge" }, () => ({
          contents:
            "export const call=(command,args)=>window.__figmaQAInvoke(command,args);export const errorText=e=>e.message||String(e);",
          loader: "js",
        }));
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({
          path: "store",
          namespace: "qa",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=selector=>selector(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};",
          loader: "js",
        }));
      },
    },
  ],
});
const config = join(output, "tauri.qa.json");
await writeFile(
  config,
  JSON.stringify({
    identifier,
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false },
    app: {
      windows: [
        {
          label: "main",
          title: "设计稿插件原生验收",
          width: 1120,
          height: 850,
        },
      ],
    },
  }),
);
let native;
try {
  await new Promise((done, reject) => {
    const c = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    c.on("error", reject);
    c.on("exit", (code) => (code === 0 ? done() : reject(Error("原生构建失败 " + code))));
  });
  native = spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
    stdio: "inherit",
  });
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("原生插件验收超时")), 90000)),
    ),
  ]).finally(() => clearTimeout(timer));
  assert.equal(report.passed, true, JSON.stringify(report));
  // Query the actual installed plugin through the same MCP subprocess an Agent receives.
  const peer = spawn(
    resolve("apps/desktop/src-tauri/target/debug/lumo"),
    ["--plugin-mcp", dataRoot, "figma-qa"],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const pending = new Map();
  let buffer = "";
  peer.stdout.on("data", (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      try {
        const reply = JSON.parse(line);
        pending.get(reply.id)?.(reply);
        pending.delete(reply.id);
      } catch {}
    }
  });
  let serial = 0;
  const rpc = (method, params = {}) =>
    new Promise((done, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("MCP timeout"));
      }, 10000);
      pending.set(id, (value) => {
        clearTimeout(timer);
        done(value.result);
      });
      peer.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  try {
    const init = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "lumo-native-qa", version: "1" },
    });
    assert.ok(init.capabilities.tools);
    const list = await rpc("tools/list");
    assert.equal(list.tools.length, 3);
    const notesTool = list.tools.find((t) => t.name.endsWith("design_annotations"));
    assert.ok(notesTool);
    const notes = await rpc("tools/call", {
      name: notesTool.name,
      arguments: { reference: report.grant.id },
    });
    assert.ok(!notes.isError);
    const value = JSON.parse(notes.content[0].text);
    assert.equal(value.annotations[0].description, "点击进入详情，返回保留勾选状态");
    assert.equal(value.annotations[0].target, "详情页面");
    assert.ok(Math.abs(value.annotations[0].x - 0.25) < 0.01);
    assert.ok(Math.abs(value.annotations[0].y - 0.5) < 0.01);
    const denied = await rpc("tools/call", {
      name: notesTool.name,
      arguments: { reference: "not-granted" },
    });
    assert.equal(denied.isError, true);
    const disk = JSON.parse(await readFile(join(dataRoot, "workspace.json"), "utf8"));
    disk.plugins[0].enabled = false;
    await writeFile(join(dataRoot, "workspace.json"), JSON.stringify(disk));
    const revoked = await rpc("tools/call", {
      name: notesTool.name,
      arguments: { reference: report.grant.id },
    });
    assert.equal(revoked.isError, true);
    assert.equal((await rpc("tools/list")).tools.length, 0);
    report.checks.push("真实 MCP 子进程按需读取定位标注；无效引用和插件停用均拒绝访问");
  } finally {
    peer.stdin.end();
    peer.kill();
  }
  await writeFile(
    "work/figma-plugin-native.json",
    JSON.stringify(
      {
        ...report,
        draft: {
          ...report.draft,
          attachments: report.draft.attachments.map(({ preview, ...a }) => a),
        },
      },
      null,
      2,
    ),
  );
  console.log("PASS", report.checks.join("\nPASS "));
} finally {
  native?.kill();
  server.close();
  await rm(temp, { recursive: true, force: true });
  await rm(dataRoot, { recursive: true, force: true });
}
