// Capture field styles from insertion through generation and keyboard focus.
import { build, readStyles } from "./lib/build-frontend.mjs";
import { chromium, webkit } from "playwright";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";

const out = resolve("work/deploy/editor-focus-qa");
await mkdir(out, { recursive: true });
const theme = await readStyles("apps/desktop/src/theme.less");
const css = process.env.LUMO_QA_INSTALLED_CSS
  ? (await readFile(process.env.LUMO_QA_INSTALLED_CSS, "utf8")).match(
      /<style[^>]*>([\s\S]*?)<\/style>/,
    )[1]
  : await readStyles(
      "packages/ui/style.less",
      "plugins/requirements/src/style.less",
      "packages/document-editor/src/style.less",
    );
await writeFile(resolve(out, "style.css"), theme + css);
await writeFile(
  resolve(out, "index.html"),
  `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><style>body{overflow:auto}#root{max-width:960px;margin:24px auto;padding:20px}.requirements-app{height:auto;min-height:800px}#test-bar{height:58px;display:flex;align-items:center}</style><div id="root" class="requirements-app" data-document-workspace></div><script src="test.js"></script>`,
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "jsx",
    contents: `
import React from 'react';import{createRoot}from'react-dom/client';
import{DocumentEditor,useDocumentEditor}from'./packages/document-editor/src/index.tsx';
const events=new Set();window.lumo={on:(name,cb)=>{events.add(cb);return()=>events.delete(cb)},invoke:async(name,args)=>{
if(name==='editor.context')return{profileId:'fixture',profiles:[{id:'fixture',name:'焦点验收模型'}],roles:[]};
if(name==='editor.assist'){await new Promise(r=>setTimeout(r,150));for(const cb of events)cb({requestId:args.requestId,delta:'第一段流式内容'});await new Promise(r=>setTimeout(r,450));return{text:'第一段流式内容，生成完成。'}};
if(name==='editor.cancel')return{};throw Error(name)}};
function App(){const editor=useDocumentEditor({content:'<p>验证选中文字后续写和润色的弹窗。</p>'});window.editor=editor;return <><div id="test-bar"><h1>文档编辑</h1></div><DocumentEditor editor={editor} contextTitle="焦点回归验收"/></>};createRoot(document.getElementById('root')).render(<App/>);
`,
  },
  bundle: true,
  jsx: "automatic",
  format: "iife",
  outfile: resolve(out, "test.js"),
  alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = createServer(async (req, res) => {
  try {
    const path = resolve(out, "." + new URL(req.url, "http://localhost").pathname);
    if (!path.startsWith(out + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" }[extname(path)] ||
        "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const results = [];
try {
  for (const [name, engine] of [
    ["chromium", chromium],
    ["webkit", webkit],
  ]) {
    if (name === "webkit" && process.env.LUMO_QA_CHROMIUM_ONLY === "1") continue;
    const browser = await engine.launch({
      headless: true,
      ...(name === "chromium" ? { channel: "chrome" } : {}),
    });
    try {
      for (const theme of ["light", "dark"]) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 950 } });
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto("http://127.0.0.1:" + server.address().port + "/index.html");
        await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        await page.locator(".lde-toolbar").waitFor();
        await page.evaluate(() => {
          window.fieldFrames = [];
          const sample = (phase) => {
            const field = document.querySelector(".lde-quick-content");
            if (!field) return;
            const s = getComputedStyle(field);
            window.fieldFrames.push({
              phase,
              disabled: field.disabled,
              focused: field === document.activeElement,
              outline: s.outlineStyle,
              outlineWidth: s.outlineWidth,
              appearance: s.webkitAppearance || s.appearance,
              shadow: s.boxShadow,
              radius: s.borderRadius,
            });
          };
          new MutationObserver(() => sample("mutation")).observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
          });
          document.addEventListener("focusin", () => sample("focus"));
          const frame = () => {
            sample("paint");
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
        for (const action of ["润色", "续写", "润色"]) {
          const startFrame = await page.evaluate(() => window.fieldFrames.length);
          await page.evaluate(() => window.editor.commands.setTextSelection({ from: 1, to: 9 }));
          await page.getByRole("button", { name: action, exact: true }).click();
          const field = page.getByRole("textbox", { name: "AI 编辑建议" });
          await page.waitForFunction(() => {
            const f = document.querySelector(".lde-quick-content");
            return f?.disabled && f.value === "第一段流式内容";
          });
          await page.waitForFunction(() => {
            const f = document.querySelector(".lde-quick-content");
            return f && !f.disabled && f.value.includes("生成完成");
          });
          const openingFrames = await page.evaluate(
            (start) => window.fieldFrames.slice(start),
            startFrame,
          );
          assert.ok(
            openingFrames.length > 0 && openingFrames.every((f) => !f.focused),
            "Opening must not focus the textarea immediately before disabling it",
          );
          await field.click();
          await page.keyboard.type(" 手工修订");
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          assert.ok(await field.evaluate((el) => el === document.activeElement));
          await page.screenshot({ path: resolve(out, name + "-" + theme + "-" + action + ".png") });
          await page.getByRole("button", { name: "关闭 AI 辅助" }).click();
        }
        const frames = await page.evaluate(() => window.fieldFrames);
        assert.ok(frames.length > 20);
        for (const f of frames) {
          assert.ok(
            f.outline === "none" || f.outlineWidth === "0px",
            JSON.stringify({ name, theme, f }),
          );
          assert.equal(f.appearance, "none", JSON.stringify({ name, theme, f }));
          assert.equal(f.radius, "8px", JSON.stringify({ name, theme, f }));
          if (f.focused) assert.ok(!f.shadow.includes("rgb(0, 0, 0)"), JSON.stringify(f));
        }
        assert.ok(frames.some((f) => f.disabled) && frames.some((f) => f.focused));
        assert.deepEqual(errors, []);
        results.push({ engine: name, theme, frames: frames.length, samples: frames });
        console.log(
          "PASS",
          name,
          theme,
          frames.length,
          "frames; open/reopen, streaming, editable and keyboard focus",
        );
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
  await writeFile(resolve(out, "result.json"), JSON.stringify({ passed: true, results }, null, 2));
} finally {
  server.close();
}
