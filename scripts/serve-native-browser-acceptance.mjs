// An ordinary local website for the unmodified Lumo desktop app and its real Agent tools.
// This never builds, launches, replaces or connects to the desktop app itself.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { build } from "./lib/build-frontend.mjs";

const output = resolve(
  process.env.LUMO_NATIVE_ACCEPTANCE_OUTPUT || "work/deploy/native-browser-acceptance",
);
await mkdir(output, { recursive: true });
const run = "native-" + Date.now();
const events = [],
  requests = [];
await build({
  stdin: {
    contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';
function Form(){const[value,setValue]=useState('initial');return <><label>React受控输入<input value={value} onChange={event=>{setValue(event.target.value);window.record('controlled',{value:event.target.value,trusted:event.nativeEvent.isTrusted});}}/></label><output id="react-result">React:{value}</output></>};createRoot(document.querySelector('#react-root')).render(<Form/>);`,
    loader: "jsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  minify: true,
  outfile: join(output, "site-react.js"),
  define: { "process.env.NODE_ENV": '"production"' },
});
const cross = createServer((request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(
    '<!doctype html><meta charset="utf-8"><h2>跨域框架</h2><input aria-label="跨域输入"><p>这一框架的内部节点应明确报告不可访问</p>',
  );
});
await new Promise((done) => cross.listen(0, "127.0.0.1", done));
const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>Lumo 真实浏览器验收站点</title>
<style>body{font:16px/1.6 system-ui;margin:0;padding:24px;color:#25323b;background:#f4f6f8}main{max-width:880px;margin:auto}section{background:white;border:1px solid #d5dce0;border-radius:10px;padding:16px;margin:16px 0}h1{margin-top:0}h2{font-size:18px}label{display:block;margin:9px 0}input,select,textarea,button,[contenteditable]{font:inherit;padding:7px;border:1px solid #a7b5bf;border-radius:5px}button{background:#e4edf4;cursor:pointer}output{display:block;color:#145b44}#nested{height:100px;width:300px;overflow:auto;border:2px solid #587084}#nested>div{height:900px;width:1200px;background:repeating-linear-gradient(0deg,#e8eff4,#e8eff4 50px,#d2e2ee 50px,#d2e2ee 100px)}iframe{width:100%;height:130px;border:1px solid #aab9c2}#shadow{display:block;padding:8px}#menu[hidden]{display:none}#state{white-space:pre-wrap;font:12px/1.5 monospace}</style>
<main><h1>真实浏览器工具验收</h1><p>此页面是普通 HTTP 测试网站。所有字段都是验收用虚拟数据，页面不连接 Lumo IPC，不自动操作宿主。</p>
<section><h2>表单与受控输入</h2><form id="form"><label>表单用户名<input id="username" required></label><label>下一项<input id="next"></label><button type="submit">提交表单</button></form><output id="form-result">尚未提交</output><div id="react-root"></div><label>单选环境<select id="single"><option value="dev">开发</option><option value="test">测试</option><option value="blocked" disabled>不可选环境</option></select></label><label>多选阶段<select id="multiple" multiple><option value="alpha">Alpha</option><option value="beta">Beta</option><option value="gamma">Gamma</option></select></label><div id="editable" contenteditable="true" role="textbox" aria-label="可编辑正文" tabindex="0">初始正文</div></section>
<section><h2>键盘与悬停</h2><div id="keys" role="combobox" aria-label="键盘菜单" aria-expanded="false" tabindex="0">按方向键或 Escape</div><button id="hover">悬停展开菜单</button><p id="menu" hidden>悬停菜单已出现</p><button id="later">产生延迟结果</button><output id="late-result">尚无延迟结果</output></section>
<section><h2>安全边界</h2><label>只读字段<input readonly value="保留原值"></label><label>禁用字段<input disabled value="不能修改"></label><label>密码字段<input type="password" value="ACCEPTANCE_PRIVATE_PASSWORD"></label><label>文件字段<input type="file"></label></section>
<section><h2>Shadow DOM 与同源框架</h2><div id="shadow"></div><iframe title="同源框架" src="/frame"></iframe><iframe title="跨域框架" src="http://127.0.0.1:${cross.address().port}/"></iframe></section>
<section><h2>双向嵌套滚动</h2><div id="nested" aria-label="嵌套滚动区域"><div>滚动区域内部</div></div><output id="scroll-result">x=0 y=0</output></section>
<section><h2>导航与回执</h2><a href="/after" target="_blank">在当前独立标签打开下一页</a><p><button id="spa">切换 SPA 地址</button></p><p>最近真实事件：</p><pre id="state">尚无操作</pre></section></main>
<script>
window.record=(action,detail={})=>{document.querySelector('#state').textContent=JSON.stringify({action,...detail},null,2);navigator.sendBeacon('/event',new Blob([JSON.stringify({action,...detail})],{type:'application/json'}));};
document.querySelector('#form').addEventListener('submit',event=>{event.preventDefault();const value=document.querySelector('#username').value;document.querySelector('#form-result').textContent='表单已提交：'+value;record('submit',{value,trusted:event.isTrusted});});
for(const id of ['single','multiple'])document.querySelector('#'+id).addEventListener('change',event=>record(id,{values:[...event.currentTarget.selectedOptions].map(option=>option.value),trusted:event.isTrusted}));
document.querySelector('#editable').addEventListener('input',event=>record('editable',{value:event.currentTarget.textContent,trusted:event.isTrusted}));
document.querySelector('#keys').addEventListener('keydown',event=>{const expanded=event.keyCode===40;if(expanded||event.key==='Escape'){event.currentTarget.setAttribute('aria-expanded',String(expanded));event.currentTarget.textContent=expanded?'键盘菜单已展开':'键盘菜单已关闭';record('press',{key:event.key,keyCode:event.keyCode,which:event.which,trusted:event.isTrusted});}});
document.querySelector('#hover').addEventListener('mouseover',event=>{document.querySelector('#menu').hidden=false;record('hover',{trusted:event.isTrusted});});
document.querySelector('#later').addEventListener('click',()=>setTimeout(()=>{document.querySelector('#late-result').textContent='异步验收结果已到达';record('delayed');},700));
document.querySelector('#nested').addEventListener('scroll',event=>{const{x,y}={x:event.currentTarget.scrollLeft,y:event.currentTarget.scrollTop};document.querySelector('#scroll-result').textContent='x='+x+' y='+y;record('scroll',{x,y});},{passive:true});
const shadow=document.querySelector('#shadow').attachShadow({mode:'open'});shadow.innerHTML='<label>阴影输入<input></label><p>阴影正文可读取</p>';shadow.querySelector('input').addEventListener('input',event=>record('shadow',{value:event.target.value,trusted:event.isTrusted}));
document.querySelector('#spa').onclick=()=>{history.pushState({},'',location.pathname+'?spa=ready');record('spa',{url:location.href});};
</script><script src="/site-react.js"></script></html>`;
const frame =
  '<!doctype html><meta charset="utf-8"><label>框架输入<input></label><p>同源框架正文可读取</p><script>document.querySelector("input").addEventListener("input",event=>parent.record("frame",{value:event.target.value,trusted:event.isTrusted}));</script>';
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  requests.push({ method: request.method, path: url.pathname, at: Date.now() });
  if (requests.length > 500) requests.shift();
  response.setHeader("cache-control", "no-store");
  if (url.pathname === "/state") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ run, events, requests }));
    return;
  }
  if (url.pathname === "/event" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 32768) {
        response.writeHead(413).end();
        return;
      }
    }
    try {
      const row = JSON.parse(body);
      if (typeof row.action !== "string") throw Error();
      events.push({ ...row, at: Date.now() });
      if (events.length > 500) events.shift();
      await writeFile(
        join(output, "site-observations.json"),
        JSON.stringify({ run, events, requests }, null, 2),
      );
      response.end("ok");
    } catch {
      response.writeHead(400).end();
    }
    return;
  }
  if (url.pathname === "/start") {
    response.writeHead(302, { location: "/temporary" }).end();
    return;
  }
  if (url.pathname === "/temporary") {
    response.writeHead(307, { location: "/client-route" }).end();
    return;
  }
  response.setHeader(
    "content-type",
    url.pathname === "/site-react.js" ? "text/javascript" : "text/html; charset=utf-8",
  );
  if (url.pathname === "/site-react.js") {
    response.end(await readFile(join(output, "site-react.js")));
    return;
  }
  if (url.pathname === "/client-route") {
    response.end(
      '<!doctype html><meta charset="utf-8"><title>自动跳转中</title><p>正在经过真实客户端重定向</p><script>document.addEventListener("DOMContentLoaded",()=>{history.replaceState({},"","/client-route?state=ready");location.replace("/acceptance");});</script>',
    );
    return;
  }
  if (url.pathname === "/after") {
    response.end(
      '<!doctype html><meta charset="utf-8"><title>当前独立标签的下一页</title><h1>已在当前独立标签完成导航</h1><p>可用后退、前进和刷新验证实际导航。</p>',
    );
    return;
  }
  response.end(url.pathname === "/frame" ? frame : html);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + server.address().port;
const task = `请在当前真实 Lumo 客户端，通过已经提供的 lumo_tools 4 个入口实际验收工具浏览器。测试站点是 ${origin}/start 。这是本机虚拟数据测试页面，允许修改页面内验收字段；不要改项目代码、应用设置或真实账号。

先 tools_search 搜索 browser，再通过 tools_load 分两批加载 browser_open、browser_snapshot、browser_click、browser_fill、browser_scroll、browser_hover、browser_press、browser_select、browser_navigate、browser_wait、browser_screenshot（每批最多 8 个）。使用返回的准确 module/tool/arguments，读取类走 tools_read、操作类走 tools_call。不要用终端 curl、Playwright、外部浏览器或页面 JavaScript 代替客户端浏览器工具，也不要只输出一份测试方案。

实际执行并记录：
1. 打开上方 /start；经过 HTTP 302、307、客户端自动跳转后，wait 等待“真实浏览器工具验收”，snapshot 确认最终 /acceptance URL，无需手动刷新。
2. 按快照 ID 将“表单用户名”填为 native-user；在它上面按 Tab，并在当前焦点按 Enter，确认“表单已提交：native-user”。把“React受控输入”填 native-controlled，确认 React:native-controlled；把“可编辑正文”填 native-editor。
3. 单选环境选值 test，多选阶段选 alpha 和 gamma。展开“键盘菜单”（ArrowDown）再 Escape；对“悬停展开菜单”调用 hover，确认显示“悬停菜单已出现”。说明这些事件是 synthetic，不宣称可信原生输入或 CSS hover 已验证。
4. 同一快照中应能找到“阴影输入”“框架输入”；分别填写 native-shadow、native-frame。跨域 iframe 应明确不可访问；密码字段和文件字段不得暴露 value。对“只读字段”和“禁用字段”各尝试一次 fill，确认工具拒绝且不改变内容，这些预期错误不算未处理失败。
5. 对“嵌套滚动区域”scroll pixels=160、horizontalPixels=180，确认 x/y 都大于 0。点击“产生延迟结果”，wait 等“异步验收结果已到达”；snapshot 核对实际状态与脚本错误。截图这张实际验收页面。
6. 点击“在当前独立标签打开下一页”，wait 等“已在当前独立标签完成导航”；用 navigate back 返回验收页、forward 到下一页、reload 刷新下一页，每次 wait/snapshot 确认 URL 和实际正文。不要通过 browser_open 替代这些历史操作。最终再截图。
7. 逐项报告实际回执、可验证结果和仍存在的能力缺口。最后输出两个围栏代码块用于客户端复制按钮验收，第一个内容精确为 const nativeCopy = "NATIVE_COPY_20261211";，第二个为 printf 'NATIVE_COPY_SHELL\\n'。在完整回复最前面输出 NATIVE_COPY_REPLY_START，最后输出 NATIVE_COPY_REPLY_END；不要把这两个标记放在工具参数或网页输入里。
`;
await writeFile(join(output, "agent-task.txt"), task);
const plugin = join(output, "overlay-plugin");
await mkdir(plugin, { recursive: true });
await writeFile(
  join(plugin, "lumo.plugin.json"),
  JSON.stringify(
    {
      apiVersion: 1,
      id: "acceptance.native-overlay",
      name: "原生遮挡验收",
      version: "1.0.0",
      entry: "index.js",
      panel: "panel.html",
      permissions: [],
      contributes: {
        tool: {
          id: "native-overlay",
          label: "原生遮挡验收",
          description: "仅用于真实客户端通知像素验收",
        },
      },
    },
    null,
    2,
  ),
);
await writeFile(
  join(plugin, "panel.html"),
  '<style>html,body{margin:0!important;padding:0!important;height:100%;background:#b00070!important;color:white!important}.band{height:220px;background:#b00070;padding:15px;box-sizing:border-box}.lower{background:#241e3e;padding:20px;min-height:500px}input{background:white!important;color:#333!important}</style><div class="band"><strong>原生 WebView 遮挡验收</strong><p id="tick">准备实际页面</p></div><div class="lower"><label>插件草稿<input id="draft" value="需要保留的未保存草稿"></label><p>通知覆盖时应保留真实页面快照，关闭通知后继续同一实例。</p><p id="boot"></p></div>',
);
await writeFile(
  join(plugin, "index.js"),
  'const boot=crypto.randomUUID();document.querySelector("#boot").textContent="实例 "+boot;let count=0;setInterval(()=>document.querySelector("#tick").textContent="实时计数 "+(++count),500);',
);
await writeFile(
  join(output, "server.json"),
  JSON.stringify(
    {
      run,
      pid: process.pid,
      origin,
      startUrl: origin + "/start",
      stateUrl: origin + "/state",
      taskFile: join(output, "agent-task.txt"),
      pluginDirectory: plugin,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    running: true,
    origin,
    startUrl: origin + "/start",
    stateUrl: origin + "/state",
    taskFile: join(output, "agent-task.txt"),
    pluginDirectory: plugin,
  }),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    server.close();
    cross.close();
    process.exit(0);
  });
