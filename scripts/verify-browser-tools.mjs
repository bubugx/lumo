import { compileNativeScript } from "../apps/desktop/scripts/build-native-scripts.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "./lib/build-frontend.mjs";
import { chromium, webkit } from "playwright";

const artifacts = resolve("work/deploy/browser-tools");
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(tmpdir(), "lumo-browser-tools-"));
const production = await compileNativeScript("browser-tools");
await build({
  stdin: {
    contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';
function App(){const[value,setValue]=useState('initial');return <><label>受控输入<input value={value} onChange={e=>{setValue(e.target.value);window.controlled=e.target.value;}}/></label><output>React:{value}</output></>;}
createRoot(document.getElementById('react-root')).render(<App/>);`,
    loader: "jsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  outfile: join(output, "react.js"),
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
const frame =
  '<!doctype html><meta charset="utf-8"><label>框架输入<input></label><button onclick="parent.frameClicked=true">框架按钮</button><p>同源框架正文</p>';
const other = createServer((request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end("<button>跨域内容不可访问</button>");
});
await new Promise((done) => other.listen(0, "127.0.0.1", done));
const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>工具浏览器实际页面</title>
<style>body{font:15px/1.6 system-ui;padding:20px;margin:0}label{display:block;margin:8px 0}input,textarea,select,button,[contenteditable]{font:inherit;padding:7px;border:1px solid #aaa;border-radius:5px}#nested{overflow:auto;width:240px;height:90px;border:1px solid #888}#nested>div{width:1000px;height:1000px}iframe{width:330px;height:100px}.shadow-host{display:block;padding:8px}#hover-menu[hidden]{display:none}</style>
<h1>工具浏览器回归</h1>
<form id="form"><label for="username">用户名</label><input id="username" required><label for="next">下一项</label><input id="next"><button type="submit">提交表单</button></form>
<div id="react-root"></div>
<label>单选<select id="single"><option value="a">A</option><option value="b">B</option><option value="blocked" disabled>禁用</option></select></label>
<label>多选<select id="multiple" multiple><option value="a">甲</option><option value="b">乙</option><option value="c">丙</option><optgroup label="禁用组" disabled><option value="group-blocked">不可选</option></optgroup></select></label>
<label>密码<input type="password" value="PRIVATE_PASSWORD"></label><label>上传<input type="file"></label>
<label>只读<input readonly value="readonly"></label><label>禁用<input disabled></label><fieldset disabled><input aria-label="禁用组输入"></fieldset>
<input aria-label="ARIA只读" aria-readonly="true" value="readonly"><input aria-label="ARIA禁用" aria-disabled="true">
<input aria-label="页面取消输入" value="preserved"><input aria-label="短字段" maxlength="3">
<label><input type="checkbox" checked>选中复选框</label>
<div id="editable" contenteditable="true" role="textbox" aria-label="可编辑正文" tabindex="0">initial editor</div>
<div id="keys" role="combobox" aria-label="键盘控件" tabindex="0" aria-expanded="false">键盘</div>
<button id="hover">悬停菜单</button><p id="hover-menu" hidden>菜单已展开</p>
<div id="nested" aria-label="嵌套滚动区域"><div>滚动内容</div></div>
<div id="shadow" class="shadow-host"></div>
<iframe title="同源框架" src="/frame"></iframe><iframe title="跨域框架" src="http://127.0.0.1:${other.address().port}/"></iframe>
<a href="/after" target="_blank" id="blank">新窗口链接</a><a href="/file" download>下载产物</a>
<button id="removable">待移除节点</button><div id="later"></div>
<script src="/react.js"></script><script>
document.querySelector('#form').addEventListener('submit',event=>{event.preventDefault();window.submitted=(window.submitted||0)+1;window.submittedValue=document.querySelector('#username').value;});
document.querySelector('#hover').addEventListener('mouseover',event=>{window.hoverTrusted=event.isTrusted;document.querySelector('#hover-menu').hidden=false;});
document.querySelector('#keys').addEventListener('keydown',event=>{window.keyTrusted=event.isTrusted;window.lastKey=event.key;window.lastKeyCode=event.keyCode;window.lastWhich=event.which;if(event.keyCode===40)event.currentTarget.setAttribute('aria-expanded','true');if(event.key==='Escape')event.currentTarget.setAttribute('aria-expanded','false');});
document.querySelector('#editable').addEventListener('input',event=>{window.editorValue=event.currentTarget.textContent;});
document.querySelector('[aria-label="页面取消输入"]').addEventListener('beforeinput',event=>event.preventDefault());
document.querySelector('#username').addEventListener('keydown',event=>{if(event.key==='Enter'&&event.currentTarget.value==='cancel-submit')event.preventDefault();});
document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<label for="shadow-input">阴影输入</label><input id="shadow-input"><button>阴影按钮</button><p>阴影正文</p>';
</script></html>`;
const server = createServer(async (request, response) => {
  response.setHeader(
    "content-type",
    request.url === "/react.js" ? "text/javascript" : "text/html; charset=utf-8",
  );
  response.end(
    request.url === "/react.js"
      ? await readFile(join(output, "react.js"))
      : request.url.startsWith("/frame")
        ? frame
        : request.url === "/after"
          ? "<h1>已在当前工具标签打开</h1>"
          : html,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const useWebkit = process.env.LUMO_QA_BROWSER === "webkit";
const browser = useWebkit
  ? await webkit.launch({ headless: true })
  : await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1200, height: 1000 } });
await context.addInitScript(production);
const page = await context.newPage(),
  checks = [],
  errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const run = (action, args = {}) =>
  page.evaluate(({ action, args }) => window.__lumoBrowserTools.run(action, args), {
    action,
    args,
  });
const rejected = async (action, args, expected) => {
  await assert.rejects(run(action, args), expected);
};
let snapshot;
const refresh = async () => {
  snapshot = await run("snapshot");
  return snapshot;
};
const element = (name) => {
  const item = snapshot.elements.find((item) => item.name === name);
  assert(item, "Missing control: " + name);
  return item;
};
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByText("React:initial", { exact: true }).waitFor();
  await refresh();
  assert.equal(element("用户名").value, "");
  assert.equal(element("选中复选框").checked, true);
  assert.equal(element("多选").multiple, true);
  assert.equal(
    element("多选").options.find((option) => option.value === "group-blocked").disabled,
    true,
  );
  assert.equal(element("可编辑正文").contenteditable, true);
  assert(!("value" in element("密码")) && !("value" in element("上传")));
  assert(!JSON.stringify(snapshot).includes("PRIVATE_PASSWORD"));
  assert(snapshot.text.includes("阴影正文") && snapshot.text.includes("同源框架正文"));
  assert(
    snapshot.frames.some((frame) => frame.accessible === false && frame.reason.includes("跨域")),
  );
  checks.push(
    "Snapshot reports labels, editable and ARIA controls, values, checked state, select options, open shadow DOM and same-origin frames; password/file values and cross-origin internals stay absent.",
  );

  await run("fill", { id: element("用户名").id, text: "表单用户" });
  await run("press", { id: element("用户名").id, key: "Tab" });
  assert.equal(await page.evaluate(() => document.activeElement.id), "next");
  assert.equal((await run("press", { key: "Enter" })).defaultAction, "submit");
  assert.equal(await page.evaluate(() => window.submitted), 1);
  assert.equal(await page.evaluate(() => window.submittedValue), "表单用户");
  await run("fill", { id: element("用户名").id, text: "cancel-submit" });
  await run("press", { id: element("用户名").id, key: "Enter" });
  assert.equal(await page.evaluate(() => window.submitted), 1);
  await run("fill", { id: element("受控输入").id, text: "controlled change" });
  await page.getByText("React:controlled change", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.controlled), "controlled change");
  await run("fill", { id: element("可编辑正文").id, text: "可编辑的新正文" });
  assert.equal(await page.evaluate(() => window.editorValue), "可编辑的新正文");
  checks.push(
    "Native setters update an actual React controlled input; contenteditable dispatches input; Tab moves focus and Enter submits the form once.",
  );

  await run("select", { id: element("单选").id, values: ["b"] });
  assert.equal(await page.locator("#single").inputValue(), "b");
  await run("select", { id: element("多选").id, values: ["a", "c"] });
  assert.deepEqual(
    await page
      .locator("#multiple")
      .evaluate((node) => [...node.selectedOptions].map((option) => option.value)),
    ["a", "c"],
  );
  await rejected("select", { id: element("单选").id, values: ["a", "b"] }, /只能选择一个/);
  await rejected("select", { id: element("单选").id, values: ["blocked"] }, /不可用/);
  await rejected("select", { id: element("多选").id, values: ["group-blocked"] }, /不可用/);
  assert.deepEqual(
    await page
      .locator("#multiple")
      .evaluate((node) => [...node.selectedOptions].map((option) => option.value)),
    ["a", "c"],
  );
  checks.push(
    "Single/multiple selects accept listed enabled values and reject unavailable values without partially changing selection.",
  );

  for (const name of ["只读", "ARIA只读", "禁用", "ARIA禁用", "禁用组输入", "密码", "上传"])
    await rejected("fill", { id: element(name).id, text: "must not change" }, /只读|不可用|不支持/);
  await rejected("click", { id: element("上传").id }, /不支持文件/);
  await rejected("click", { id: element("下载产物").id }, /不支持文件/);
  assert.equal(await page.getByLabel("只读", { exact: true }).inputValue(), "readonly");
  await rejected("fill", { id: element("页面取消输入").id, text: "rejected" }, /页面取消/);
  assert.equal(await page.getByLabel("页面取消输入").inputValue(), "preserved");
  await rejected("fill", { id: element("短字段").id, text: "longer than allowed" }, /超过控件/);
  checks.push(
    "Readonly, disabled, disabled-fieldset, ARIA readonly/disabled, password, file and explicit download controls reject unsupported mutations.",
  );

  const key = await run("press", { id: element("键盘控件").id, key: "ArrowDown" });
  assert.equal(key.synthetic, true);
  assert.equal(key.trusted, false);
  assert.equal(await page.evaluate(() => window.lastKeyCode), 40);
  assert.equal(await page.evaluate(() => window.lastWhich), 40);
  assert.equal(await page.locator("#keys").getAttribute("aria-expanded"), "true");
  await run("press", { key: "Escape" });
  assert.equal(await page.locator("#keys").getAttribute("aria-expanded"), "false");
  const hover = await run("hover", { id: element("悬停菜单").id });
  await page.getByText("菜单已展开", { exact: true }).waitFor();
  assert.equal(hover.synthetic, true);
  assert.equal(hover.trusted, false);
  assert.equal(await page.evaluate(() => window.hoverTrusted || window.keyTrusted), false);
  await rejected("press", { key: "Meta+Q" }, /不支持的按键/);
  checks.push(
    "Keyboard listeners and hover menus react to explicit synthetic events, with trusted/CSS/native shortcut limitations reported.",
  );

  await run("fill", { id: element("阴影输入").id, text: "shadow change" });
  assert.equal(await page.locator("#shadow").locator("input").inputValue(), "shadow change");
  await run("fill", { id: element("框架输入").id, text: "frame change" });
  assert.equal(
    await page.frameLocator('iframe[title="同源框架"]').locator("input").inputValue(),
    "frame change",
  );
  await run("click", { id: element("框架按钮").id });
  assert.equal(await page.evaluate(() => window.frameClicked), true);
  const oldFrameInput = element("框架输入").id;
  await page.locator('iframe[title="同源框架"]').evaluate((node) => {
    node.src = "/frame?revision=2";
  });
  await page.frameLocator('iframe[title="同源框架"]').locator("input").waitFor();
  await rejected("fill", { id: oldFrameInput, text: "stale document" }, /节点已变化/);
  checks.push(
    "Shadow-root and same-origin iframe actions work across realms; navigation invalidates IDs even when old iframe documents still have connected nodes.",
  );

  const scroll = await run("scroll", {
    id: element("嵌套滚动区域").id,
    pixels: 150,
    horizontalPixels: 180,
  });
  assert(scroll.x > 0 && scroll.y > 0);
  const stale = element("待移除节点").id;
  await page.locator("#removable").evaluate((node) => node.remove());
  await rejected("click", { id: stale }, /节点已变化/);
  const oldUsername = element("用户名").id;
  await refresh();
  await rejected("fill", { id: oldUsername, text: "outdated snapshot" }, /节点已变化/);
  assert.equal((await run("wait", { text: "尚未到达" })).ready, false);
  await page.evaluate(() => {
    document.querySelector("#later").textContent = "异步结果已到达";
  });
  assert.equal((await run("wait", { text: "异步结果已到达", url: "127.0.0.1" })).ready, true);
  assert.equal((await run("wait", { url: "/not-current" })).ready, false);
  await run("fill", { id: element("用户名").id, text: "wait did not invalidate IDs" });
  checks.push(
    "Nested horizontal/vertical scrolling, detached/stale node rejection and text/URL waits work; wait polling leaves snapshot IDs valid.",
  );

  await page.evaluate(() => {
    const container = document.createElement("div");
    for (let i = 0; i < 250; i++) {
      const button = document.createElement("button");
      button.textContent = "额外按钮 " + i;
      container.append(button);
    }
    document.body.append(container);
  });
  await refresh();
  assert.equal(snapshot.elements.length, 180);
  assert(snapshot.text.length <= 18000);
  checks.push("Snapshot node and text budgets remain bounded.");
  await page.screenshot({ path: join(artifacts, "browser-controls.png"), fullPage: true });
  const linkId = element("新窗口链接").id;
  let popups = 0;
  page.on("popup", () => popups++);
  await run("click", { id: linkId });
  await page.waitForURL("**/after");
  await page.getByText("已在当前工具标签打开", { exact: true }).waitFor();
  assert.equal(popups, 0);
  assert.equal(context.pages().length, 1);
  checks.push("A target=_blank link stays in the current isolated browser tab.");

  await page.evaluate(() => {
    const text = document.createElement("p");
    text.textContent = "文".repeat(17999) + "🚀";
    const button = document.createElement("button");
    button.setAttribute("aria-label", "名".repeat(159) + "🚀");
    button.textContent = "拆分边界";
    const complete = document.createElement("button");
    complete.setAttribute("aria-label", "名".repeat(158) + "🚀");
    complete.textContent = "完整边界";
    document.body.replaceChildren(text, button, complete);
  });
  await refresh();
  assert.equal(snapshot.text, "文".repeat(17999));
  assert.equal(snapshot.elements[0].name, "名".repeat(159));
  assert.equal(snapshot.elements[1].name, "名".repeat(158) + "🚀");
  checks.push("Snapshot text budgets preserve Unicode surrogate pairs at the truncation boundary.");

  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    checks,
    scriptErrors: errors,
    limits: [
      "Synthetic events are not native trusted input or CSS hover.",
      "Closed shadow roots and cross-origin frames are not accessible.",
      "File upload/download and system dialogs are unsupported.",
      `This tests the production injected script in ${useWebkit ? "WebKit" : "Chromium"}; native integration is checked separately.`,
    ],
  };
  await writeFile(join(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log("PASS " + JSON.stringify(report));
} catch (error) {
  await page.screenshot({ path: join(artifacts, "failure.png"), fullPage: true });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { passed: false, checks, error: String(error.stack || error), scriptErrors: errors },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await new Promise((done) => other.close(done));
}
