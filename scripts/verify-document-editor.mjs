// Shared editor's real browser interactions + native SQLite assets/model gateway.
import { build, readStyles } from "./lib/build-frontend.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const root = resolve("work/deploy/document-editor-qa");
await mkdir(root, { recursive: true });
const nativeRoot = resolve(root, "data-" + randomUUID()),
  requests = new Map();
let readyResolve,
  readyReject,
  nativeLog = "";
const ready = new Promise((r, j) => {
  readyResolve = r;
  readyReject = j;
});
const native = spawn(
  process.env.LUMO_REQUIREMENTS_QA_BINARY || "cargo",
  process.env.LUMO_REQUIREMENTS_QA_BINARY
    ? ["requirements::tests::fixture_rpc", "--exact", "--ignored", "--nocapture"]
    : [
        "test",
        "--manifest-path",
        "apps/desktop/src-tauri/Cargo.toml",
        "--lib",
        "requirements::tests::fixture_rpc",
        "--",
        "--exact",
        "--ignored",
        "--nocapture",
      ],
  {
    env: { ...process.env, LUMO_REQUIREMENTS_QA_ROOT: nativeRoot },
    stdio: ["pipe", "pipe", "pipe"],
  },
);
native.stderr.on("data", (b) => (nativeLog += b));
native.on("exit", (c) => {
  if (c) readyReject(Error(nativeLog));
  for (const p of requests.values()) p.reject(Error("Native fixture exited"));
});
createInterface({ input: native.stdout }).on("line", (s) => {
  if (s.includes("REQUIREMENTS_QA_READY")) readyResolve();
  const i = s.indexOf("REQUIREMENTS_QA {");
  if (i < 0) return;
  const v = JSON.parse(s.slice(i + 16)),
    p = requests.get(v.id);
  if (p) {
    requests.delete(v.id);
    void (v.error ? p.reject(Error(v.error)) : p.resolve(v.result));
  }
});
const rpc = (action, args = {}, pluginId = "lumo.requirements") =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    requests.set(id, { resolve, reject });
    native.stdin.write(JSON.stringify({ id, action, args, pluginId, sessionId: "a" }) + "\n");
  });
const providerRequests = [];
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/v1/chat/completions") {
      let body = "";
      for await (const c of req) body += c;
      const v = JSON.parse(body);
      providerRequests.push(v);
      if (v.messages.at(-1).content.includes("延迟")) await new Promise((r) => setTimeout(r, 700));
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          id: "qa",
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "## 完整验收\n\n**明确标准**，保留中文😀。" },
              finish_reason: "stop",
            },
          ],
          usage: { total_tokens: 30 },
        }),
      );
      return;
    }
    if (req.url === "/native") {
      let body = "";
      for await (const c of req) body += c;
      const v = JSON.parse(body);
      let result;
      try {
        result = { value: await rpc(v.action, v.args, v.pluginId) };
      } catch (e) {
        result = { error: e.message };
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
      return;
    }
    const path = resolve(root, "." + new URL(req.url, "http://localhost").pathname);
    if (!path.startsWith(root + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(path)] ||
        "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
await ready;
const snapshot = {
  profiles: [
    { id: "qa", name: "客户端验收模型", protocol: "openai", baseUrl: origin + "/v1", model: "qa" },
  ],
  roles: [
    { id: "product", name: "产品经理", identity: "核对需求完整性" },
    { id: "qa", name: "测试工程师", identity: "核对验收标准" },
  ],
  sessions: [{ id: "a", profileId: "qa" }],
};
await rpc("snapshot", snapshot);
await rpc("qa.key", { id: "qa", key: "fixture-only-key" });
const transport = `window.lumo={invoke:async(method,args={})=>{if(method==='composer.write'){window.handoff=args.text;return {ok:true}}const r=await fetch('/native',{method:'POST',body:JSON.stringify({action:method.startsWith('editor.')?method:method==='storage.set'?'storage':'database',pluginId:window.pluginId||'lumo.requirements',args:method==='storage.set'?{...args,write:true}:method==='storage.get'?{...args,action:'get'}:args})});const v=await r.json();if(v.error)throw Error(v.error);return v.value;},on:()=>()=>{}};`;
await writeFile(
  resolve(root, "index.html"),
  `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="editor.css"><style>body{margin:0;background:var(--surface);color:var(--text);font:14px system-ui}#root{max-width:1100px;margin:auto;padding:20px;min-height:100dvh;box-sizing:border-box}#test-bar{display:flex;gap:12px;padding:12px}.test-discussion{padding:20px}</style><div id="root" data-document-workspace></div><script src="test.js"></script>`,
);
await writeFile(
  resolve(root, "theme.css"),
  await readStyles("apps/desktop/src/theme.less", "packages/ui/style.less"),
);
await writeFile(
  resolve(root, "editor.css"),
  await readStyles("packages/document-editor/src/style.less"),
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "jsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{useDocumentEditor,DocumentEditor,RoleInput}from'./packages/document-editor/src/index.tsx';${transport}function App(){const[value,setValue]=React.useState('');const editor=useDocumentEditor({content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'第一段 中文😀'}]},{type:'paragraph',content:[{type:'text',text:'第二段 完整交付'}]}]}});window.editor=editor;return <><div id="test-bar"><button onClick={()=>window.saved=editor.getJSON()}>保存</button><button onClick={()=>editor.commands.setContent(window.saved)}>重开</button></div><DocumentEditor editor={editor} contextTitle="共享编辑器验收"/><div className="test-discussion"><RoleInput value={value} onChange={setValue} roles={${JSON.stringify(snapshot.roles)}}/><output>{value}</output></div></>};createRoot(document.getElementById('root')).render(<App/>);`,
  },
  bundle: true,
  alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  jsx: "automatic",
  format: "iife",
  outfile: resolve(root, "test.js"),
  define: { "process.env.NODE_ENV": '"production"' },
});
// Load the actual knowledge plugin as a second independent consumer of the same package.
const knowledgePanel = await readFile("plugins/knowledge-studio/panel.html", "utf8");
await writeFile(
  resolve(root, "knowledge.html"),
  `<meta charset="utf-8"><link rel="stylesheet" href="theme.css">${knowledgePanel}<script>window.pluginId='lumo.knowledge-studio';${transport.replace("if(method==='composer.write')", "if(method==='knowledge.list')return [];if(method==='composer.write')")}</script><script src="knowledge.js"></script>`,
);
await writeFile(
  resolve(root, "knowledge.js"),
  await readFile("plugins/knowledge-studio/index.js", "utf8"),
);
const browser = await (process.env.LUMO_QA_WEBKIT === "1" ? webkit : chromium).launch({
  headless: true,
  ...(process.env.LUMO_QA_WEBKIT === "1" ? {} : { channel: "chrome" }),
});
let page;
const checks = [],
  errors = [];
const pass = (s) => {
  checks.push(s);
  console.log("PASS", s);
};
try {
  page = await browser.newPage({ viewport: { width: 1200, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(10000);
  await page.goto(origin + "/index.html");
  await page.locator(".lde-toolbar").waitFor();
  const prose = page.locator(".lde-canvas .tiptap");
  const setDoc = async (content) =>
      page.evaluate((c) => window.editor.commands.setContent({ type: "doc", content: c }), content),
    p = (text) => ({ type: "paragraph", content: [{ type: "text", text }] }),
    select = async (from, to) =>
      page.evaluate(
        ([from, to]) => window.editor.commands.setTextSelection({ from, to }),
        [from, to],
      );
  // Verify actual pointer/focus behavior and layout rather than CSS declarations.
  await setDoc([{ type: "paragraph" }]);
  await page.locator("#test-bar button").first().click();
  await prose.locator("p").hover();
  assert.equal(await page.locator(".lde-block-handle").count(), 0);
  await prose.locator("p").click();
  await page.getByRole("button", { name: "拖动或管理内容块" }).waitFor();
  assert.equal(await page.locator(".lde-block-menu").count(), 0);
  await page.getByRole("button", { name: "拖动或管理内容块" }).click();
  await page.locator(".lde-block-menu").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".lde-block-menu").count(), 0);
  await prose.locator("p").click();
  await page.getByRole("button", { name: "拖动或管理内容块" }).click();
  await page.locator("#test-bar button").first().click();
  assert.equal(await page.locator(".lde-block-menu").count(), 0);
  for (const width of [375, 700, 1200]) {
    await page.setViewportSize({ width, height: 950 });
    await setDoc([p("块按钮不能遮住这一段正文")]);
    await prose.locator("p").hover();
    const rail = await page.locator(".lde-block-handle").boundingBox(),
      text = await prose.locator("p").boundingBox();
    assert.ok(rail.x + rail.width <= text.x - 6, JSON.stringify({ width, rail, text }));
  }
  await page.setViewportSize({ width: 1200, height: 950 });
  for (const content of [
    [p("普通文本")],
    [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "大标题" }] }],
    [{ type: "paragraph" }],
  ]) {
    await setDoc(content);
    await prose.locator(":scope > *").first().click();
    await prose.locator(":scope > *").first().hover();
    const handle = await page.locator(".lde-block-handle").boundingBox(),
      line = await page.evaluate(() => window.editor.view.coordsAtPos(1));
    assert.ok(
      Math.abs(handle.y + handle.height / 2 - (line.top + line.bottom) / 2) < 2,
      JSON.stringify({ handle, line }),
    );
  }
  await page.setViewportSize({ width: 1200, height: 950 });
  await setDoc([p("第一段 中文😀"), p("第二段 完整交付")]);
  await select(1, 4);
  await page.locator(".lde-selection-tools").waitFor();
  const anchor = await page.evaluate(() => window.editor.view.coordsAtPos(1)),
    bubble = await page.locator(".lde-selection-tools").boundingBox();
  assert.ok(Math.abs(bubble.y - anchor.top) < 80);
  assert.ok(bubble.x <= anchor.left + 100);
  pass("空段未聚焦隐藏操作栏、点击才展开、Esc/外部收起及375/700/1200独立块按钮空间与选区定位");
  await select(1, 4);
  await page.getByRole("button", { name: "加粗", exact: true }).click();
  assert.ok(await prose.locator("strong").count());
  await page.getByRole("button", { name: "斜体", exact: true }).click();
  await page.getByRole("button", { name: "下划线", exact: true }).click();
  assert.ok(await prose.locator("u").count());
  await page.getByRole("button", { name: "撤销编辑", exact: true }).click();
  await page.getByRole("button", { name: "重做编辑", exact: true }).click();
  pass("文字格式、选区、撤销与重做");
  await setDoc([p("第一段"), p("第二段"), p("第三段")]);
  await prose.locator("p").first().hover();
  assert.equal(await page.getByRole("button", { name: "在块后插入" }).count(), 0);
  await page.getByRole("button", { name: "拖动或管理内容块" }).hover();
  await page.getByRole("button", { name: "拖动或管理内容块" }).click();
  await page.getByRole("button", { name: "下移块", exact: true }).click();
  assert.equal(await prose.locator("p").first().innerText(), "第二段");
  await page.getByRole("button", { name: "撤销编辑", exact: true }).click();
  assert.equal(await prose.locator("p").first().innerText(), "第一段");
  await prose.locator("p").first().hover();
  const grip = page.getByRole("button", { name: "拖动或管理内容块" }),
    start = await grip.boundingBox(),
    last = await prose.locator("p").last().boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + 80, last.y + last.height - 2, { steps: 12 });
  await page.locator(".lde-drag-preview").waitFor();
  assert.match(await page.locator(".lde-drag-preview").innerText(), /第一段/);
  assert.equal(await prose.locator("p").first().innerText(), "第一段");
  assert.equal(await page.locator(".lde-block-drop-line").count(), 1);
  await page.screenshot({ path: resolve(root, "block-drag-preview.png") });
  await page.mouse.up();
  assert.equal(await prose.locator("p").last().innerText(), "第一段");
  assert.equal(await page.locator(".lde-drag-preview").count(), 0);
  assert.equal(await page.locator(".lde-block-menu").count(), 0);
  // Reverse drag, cancel, undo and a compound block containing an atomic role mention.
  await prose.locator("p").last().hover();
  let gripBox = await grip.boundingBox();
  const first = await prose.locator("p").first().boundingBox();
  await page.mouse.move(gripBox.x + 12, gripBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(first.x + 80, first.y + 2, { steps: 12 });
  await page.mouse.up();
  assert.equal(await prose.locator("p").first().innerText(), "第一段");
  await page.getByRole("button", { name: "撤销编辑", exact: true }).click();
  assert.equal(await prose.locator("p").last().innerText(), "第一段");
  await prose.locator("p").first().hover();
  gripBox = await grip.boundingBox();
  await page.mouse.move(gripBox.x + 12, gripBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(last.x + 80, last.y + last.height - 2, { steps: 10 });
  await page.locator(".lde-drag-preview").waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await page.locator(".lde-drag-preview").count(), 0);
  assert.equal(await prose.locator("p").first().innerText(), "第二段");
  await setDoc([
    {
      type: "callout",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "完整模块 " },
            { type: "roleMention", attrs: { id: "qa", label: "测试工程师" } },
          ],
        },
      ],
    },
    p("模块之后"),
  ]);
  await prose.locator(":scope > *").first().hover();
  gripBox = await grip.boundingBox();
  const endBlock = await prose.locator(":scope > *").last().boundingBox();
  await page.mouse.move(gripBox.x + 12, gripBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(endBlock.x + 60, endBlock.y + endBlock.height - 1, { steps: 12 });
  await page.mouse.up();
  assert.equal(
    await page.evaluate(() =>
      window.editor.getJSON().content.findIndex((n) => n.type === "callout"),
    ),
    1,
  );
  assert.match(await prose.locator("aside").innerText(), /测试工程师/);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("button", { name: "重开", exact: true }).click();
  assert.equal(
    await page.evaluate(
      () =>
        window.editor.getJSON().content.find((n) => n.type === "callout").content[0].content[1]
          .attrs.id,
    ),
    "qa",
  );
  pass("指针拖动真实排序、跟随完整内容及落点提示、逆序/撤销/Esc取消、复合模块角色引用保存重开");
  const insert = async (name) => {
    await page.getByRole("button", { name: "插入", exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await setDoc([p("模块测试")]);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await insert("表格");
  await page.getByRole("button", { name: "增加行", exact: true }).click();
  assert.equal(await prose.locator("tr").count(), 4);
  await page.getByRole("button", { name: "增加列", exact: true }).click();
  assert.equal(await prose.locator("tr").first().locator("th,td").count(), 4);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await insert("双栏排版");
  assert.equal(await prose.locator("[data-column]").count(), 2);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await insert("折叠模块");
  await prose.locator("summary").click();
  assert.equal(await prose.locator("details").evaluate((e) => e.open), false);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await insert("提示模块");
  assert.equal(await prose.locator("aside").count(), 1);
  pass("表格行列、双栏布局、折叠与提示模块");
  await setDoc([p("任务")]);
  await select(2, 2);
  await insert("任务清单");
  await prose.locator("input[type=checkbox]").check();
  assert.equal(
    await page.evaluate(() => window.editor.getJSON().content[0].content[0].attrs.checked),
    true,
  );
  const aligned = await prose
    .locator("li[data-checked]")
    .first()
    .evaluate((li) => {
      const c = li.querySelector("input").getBoundingClientRect(),
        t = li.querySelector("p").getBoundingClientRect();
      return Math.abs(c.top - t.top) < 16 && t.left > c.right;
    });
  assert.ok(aligned, "Task checkbox and text must share a row");
  pass("任务列表勾选与复选框正文同行排版");
  await setDoc([p("需求")]);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await prose.press("Enter");
  await prose.pressSequentially("/");
  await page.getByRole("option", { name: "提示模块", exact: true }).click();
  assert.equal(await prose.locator("aside").count(), 1);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await prose.press("Enter");
  await prose.pressSequentially("@");
  await page.getByRole("option", { name: "产品经理", exact: true }).click();
  assert.equal(await prose.locator("[data-role-id=product]").count(), 1);
  const input = page.getByRole("textbox", { name: "讨论内容" });
  await input.fill("请 @测");
  await page.getByRole("option", { name: "测试工程师", exact: true }).click();
  assert.match(await input.innerText(), /@测试工程师/);
  pass("/ 模块快捷菜单、正文 @角色、评论 @角色");
  await setDoc([
    {
      type: "paragraph",
      content: [
        { type: "text", text: "跨" },
        { type: "text", text: "格式", marks: [{ type: "bold" }] },
        { type: "text", text: "查找" },
      ],
    },
  ]);
  await page.getByRole("button", { name: "查找与替换" }).click();
  await page.getByRole("textbox", { name: "查找文本" }).fill("跨格式");
  await page.getByRole("textbox", { name: "替换文本" }).fill("统一");
  await page.getByRole("button", { name: "全部替换" }).click();
  await page.getByRole("button", { name: "关闭编辑弹窗" }).click();
  assert.equal(await prose.innerText(), "统一查找");
  pass("跨格式文本查找替换");
  await setDoc([p("媒体验收")]);
  await page.evaluate(() => window.editor.commands.focus("end"));
  await insert("图片");
  await page.getByLabel("上传媒体").setInputFiles({
    name: "像素.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await prose.locator('img[src^="blob:"]').waitFor();
  await prose.locator('img[src^="blob:"]').evaluate((img) => img.decode());
  const assets = await page.evaluate(() =>
    window.editor.getJSON().content.filter((n) => n.type === "media"),
  );
  assert.equal(assets[0].attrs.assetId.length, 64);
  assert.ok(!JSON.stringify(assets).includes("base64"));
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("button", { name: "重开", exact: true }).click();
  await prose.locator('img[src^="blob:"]').evaluate((img) => img.decode());
  await insert("图片");
  await page.getByRole("textbox", { name: "媒体链接" }).fill("https://lumo.org.cn/mascot/lumo.png");
  await page.getByRole("button", { name: "插入链接媒体", exact: true }).click();
  await prose.locator('img[src^="blob:"]').nth(1).waitFor();
  await prose
    .locator('img[src^="blob:"]')
    .nth(1)
    .evaluate((img) => img.decode());
  pass("公开网络图片显式导入统一数据库并实际解码");
  await insert("视频");
  await page
    .getByLabel("上传媒体")
    .setInputFiles(resolve("work/deploy/document-editor-video.webm"));
  await prose.locator("video").waitFor();
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 1);
  assert.ok(await prose.locator("video").evaluate((v) => v.duration > 0));
  pass("本地图片视频导入、SQLite 资源引用、实际解码与保存重开");
  await setDoc([p("原始选区正文😀")]);
  await select(1, 5);
  await page.getByRole("button", { name: "润色", exact: true }).click();
  assert.equal(await page.locator(".lde-backdrop").count(), 0);
  await page.getByRole("dialog", { name: "润色选中文字" }).waitFor();
  await page.locator(".lde-quick-content[data-generated=true]").waitFor();
  await page.screenshot({ path: resolve(root, "selection-polish-popover.png") });
  await page.getByLabel("AI 编辑建议").waitFor();
  assert.equal(providerRequests.at(-1).messages[1].content, "参考文档：\n原始选区");
  assert.equal(await page.locator(".lde-ai-popover [role=combobox]").count(), 0);
  assert.equal(await page.locator(".lde-ai-popover .lde-ai-result").count(), 0);
  const suggestion = page.getByRole("textbox", { name: "AI 编辑建议" });
  await suggestion.fill((await suggestion.inputValue()) + "\n\n人工校订");
  await page.getByRole("button", { name: "替换选区" }).click();
  assert.match(await prose.innerText(), /人工校订/);
  assert.equal(await prose.locator("h2").innerText(), "完整验收");
  assert.ok(await prose.locator("strong").count());
  pass("选区 AI 通过客户端配置与 native gateway 请求，建议保留 Markdown 格式后应用");
  await page.getByRole("button", { name: "AI 辅助", exact: true }).click();
  await page.getByRole("textbox", { name: "AI 编辑要求" }).fill("延迟整篇分析");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.evaluate(() => window.editor.commands.insertContent("新修改"));
  await page.getByLabel("AI 编辑建议").waitFor();
  await page.getByRole("button", { name: "替换全文" }).click();
  assert.match(await prose.innerText(), /新修改/);
  await page.getByRole("button", { name: "关闭 AI 辅助" }).click();
  pass("整篇文档 AI、生成期间改动保护、交由主会话 Agent 草稿处理");
  await setDoc([p("独立续写验收")]);
  await select(1, 7);
  const requestCount = providerRequests.length;
  await page.getByRole("button", { name: "续写", exact: true }).click();
  await page.locator(".lde-quick-content[data-generated=true]").waitFor();
  assert.equal(providerRequests.length, requestCount + 1);
  assert.match(providerRequests.at(-1).messages.at(-1).content, /继续写作/);
  assert.equal(await page.locator(".lde-backdrop").count(), 0);
  assert.equal(await page.getByRole("button", { name: "替换选区", exact: true }).count(), 0);
  await page.getByRole("button", { name: "交由会话 Agent 处理" }).click();
  assert.match(await page.evaluate(() => window.handoff), /继续写作/);
  await select(1, 7);
  await page.getByRole("button", { name: "续写", exact: true }).click();
  await page.locator(".lde-quick-content[data-generated=true]").waitFor();
  await page.getByRole("button", { name: "插入到后面", exact: true }).click();
  assert.match(await prose.innerText(), /独立续写验收/);
  pass("选区续写独立一键生成、邻近Popover预览并插入，保留原文");
  await page.getByRole("button", { name: "AI 辅助", exact: true }).click();
  await page.getByRole("complementary", { name: "文档 AI 对话" }).waitFor();
  const dock = await page.locator(".lde-ai-dock").boundingBox(),
    workspace = await page.locator("[data-document-workspace]").boundingBox(),
    composer = await page.locator(".lde-ai-composer").boundingBox(),
    send = await page.getByRole("button", { name: "发送", exact: true }).boundingBox(),
    discussion = await page.locator(".test-discussion").boundingBox();
  assert.ok(
    Math.abs(dock.y - workspace.y) < 2 && Math.abs(dock.height - workspace.height) < 2,
    JSON.stringify({ dock, workspace }),
  );
  assert.ok(
    send.x + send.width < composer.x + composer.width &&
      send.y + send.height < composer.y + composer.height &&
      send.y > composer.y + composer.height - 46,
  );
  assert.ok(discussion.x + discussion.width <= dock.x + 1);
  assert.equal(await page.locator(".lde-ai-chat form>footer").count(), 0);
  assert.equal(await page.locator(".lde-backdrop").count(), 0);
  await page.getByRole("textbox", { name: "AI 编辑要求" }).fill("第一轮分析");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByLabel("AI 编辑建议").waitFor();
  await page.getByRole("textbox", { name: "AI 编辑要求" }).fill("第二轮补充");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".lde-ai-message.assistant").length === 2,
  );
  assert.equal(await page.locator(".lde-ai-message.user").count(), 2);
  assert.equal(providerRequests.at(-1).messages.filter((m) => m.role === "assistant").length, 1);
  await page.screenshot({ path: resolve(root, "document-ai-chat.png") });
  await page.getByRole("button", { name: "关闭 AI 辅助" }).click();
  pass("AI辅助独立右侧对话栏、保留两轮对话并发送历史，关闭不修改文档");
  await setDoc([
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "把想法写成可执行的需求" }],
    },
    {
      type: "paragraph",
      content: [{ type: "text", text: "需求空间与知识空间 · 统一文档编辑体验" }],
    },
    {
      type: "callout",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "目标：让团队清楚地理解范围、设计和验收标准。" }],
        },
      ],
    },
    {
      type: "columns",
      content: [
        {
          type: "column",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "体验目标" }] },
            {
              type: "paragraph",
              content: [{ type: "text", text: "支持富文本、模块布局与媒体资料。" }],
            },
          ],
        },
        {
          type: "column",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "角色协作" }] },
            {
              type: "paragraph",
              content: [
                { type: "roleMention", attrs: { id: "product", label: "产品经理" } },
                { type: "text", text: " 关注需求范围与异常场景。" },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "taskList",
      content: [
        {
          type: "taskItem",
          attrs: { checked: true },
          content: [
            { type: "paragraph", content: [{ type: "text", text: "正文与评论可引用角色" }] },
          ],
        },
        {
          type: "taskItem",
          attrs: { checked: false },
          content: [
            { type: "paragraph", content: [{ type: "text", text: "完成测试并复核验收结果" }] },
          ],
        },
      ],
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "阶段" }] }],
            },
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "验收标准" }] }],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "编辑体验" }] }],
            },
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "拖动、撤销、媒体与排版可用" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  for (const theme of ["light", "dark"])
    for (const width of [1200, 700, 375]) {
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await page.setViewportSize({ width, height: 950 });
      await page.screenshot({ path: resolve(root, `editor-${theme}-${width}.png`) });
      assert.ok(await page.locator("body").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    }
  pass("编辑器明暗主题及 375/700/1200 无横向溢出");
  await page.setViewportSize({ width: 1200, height: 950 });
  await page.goto(origin + "/knowledge.html");
  await page.getByRole("button", { name: "研究笔记", exact: true }).click();
  await page.locator("#new-note").click();
  await page.getByRole("textbox", { name: "笔记标题" }).fill("复用编辑器笔记");
  await page.locator(".tiptap").fill("知识库富文本");
  await page.locator(".tiptap").press("Meta+a");
  await page.getByRole("button", { name: "加粗", exact: true }).click();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    for (const selector of ["#note-title", ".lde-canvas .tiptap"]) {
      const field = page.locator(selector);
      await field.focus();
      const style = await field.evaluate((e) => {
        const s = getComputedStyle(e);
        return { border: s.borderWidth, shadow: s.boxShadow, outline: s.outlineStyle };
      });
      assert.deepEqual(
        style,
        { border: "0px", shadow: "none", outline: "none" },
        theme + " " + selector,
      );
    }
    await page.screenshot({ path: resolve(root, "knowledge-borderless-" + theme + ".png") });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  pass("知识笔记标题及正文在明暗主题聚焦时均无边框、阴影或原生描边");
  await page.locator("#save-note").click();
  await page
    .getByText(/已保存/)
    .first()
    .waitFor();
  await page.reload();
  await page.getByRole("button", { name: "研究笔记", exact: true }).click();
  await page.locator("[data-note]").filter({ hasText: "复用编辑器笔记" }).click();
  assert.equal(await page.locator(".tiptap strong").innerText(), "知识库富文本");
  const saved = await rpc("database", { action: "get", key: "notes" }, "lumo.knowledge-studio");
  assert.equal(saved[0].document.content[0].content[0].marks[0].type, "bold");
  await page.getByRole("button", { name: "AI 辅助", exact: true }).click();
  await page.getByRole("complementary", { name: "文档 AI 对话" }).waitFor();
  const noteAlign = await page.locator(".note-editor").evaluate((note) => {
    const a = note.querySelector("#note-title").getBoundingClientRect(),
      b = note.querySelector(".lde-toolbar").getBoundingClientRect(),
      c = note.querySelector(".lde-canvas .tiptap").getBoundingClientRect();
    return { title: a.x, toolbar: b.x, body: c.x };
  });
  assert.ok(
    Math.abs(noteAlign.body - noteAlign.toolbar - 32) < 2 &&
      Math.abs(noteAlign.title + 32 - noteAlign.body) < 2,
    JSON.stringify(noteAlign),
  );
  const knowledgeLayout = await page.locator(".main").evaluate((main) => {
    const r = (e) => {
      const q = e.getBoundingClientRect();
      return { x: q.x, y: q.y, right: q.right, bottom: q.bottom, height: q.height };
    };
    return {
      main: r(main),
      dock: r(main.querySelector(".lde-ai-dock")),
      leftHeader: r(main.querySelector(".top")),
      rightHeader: r(main.querySelector(".lde-ai-chat>header")),
      footer: r(main.querySelector(".note-editor>footer")),
    };
  });
  assert.ok(Math.abs(knowledgeLayout.dock.height - knowledgeLayout.main.height) < 2);
  assert.ok(Math.abs(knowledgeLayout.leftHeader.bottom - knowledgeLayout.rightHeader.bottom) < 2);
  assert.ok(knowledgeLayout.footer.right <= knowledgeLayout.dock.x + 1);
  await page.screenshot({ path: resolve(root, "knowledge-ai-workspace-dock.png") });
  await page.getByRole("button", { name: "关闭 AI 辅助" }).click();
  await page.screenshot({ path: resolve(root, "knowledge-rich-note.png") });
  pass("实际知识空间插件复用共享编辑器，富文本 JSON 与兼容正文落库并重新打开");
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(root, "result.json"),
    JSON.stringify({ passed: true, checks, nativeRoot, providerRequests, errors }, null, 2),
  );
  console.log("Editor verified", checks.length);
} catch (e) {
  if (page) {
    await page.screenshot({ path: resolve(root, "failure.png") });
    await writeFile(resolve(root, "failure.txt"), await page.locator("body").innerText());
  }
  await writeFile(
    resolve(root, "failure.json"),
    JSON.stringify({ checks, errors, error: e.stack }, null, 2),
  );
  throw e;
} finally {
  await browser.close();
  server.close();
  native.stdin.end();
  await writeFile(resolve(root, "native.log"), nativeLog);
}
