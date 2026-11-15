import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const out = resolve("work/tool-mirror");
await mkdir(out, { recursive: true });
await writeFile(
  resolve(out, "index.html"),
  '<link rel="stylesheet" href="host.css"><div id="root"></div><script src="host.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{ToolSurface}from'./apps/desktop/src/components/ToolSurface';import'./apps/desktop/src/styles.css';import'./apps/desktop/src/theme.css';function App(){const[mirror,setMirror]=useState(true);window.__mirror=setMirror;return <div className="tool-mirror-card" style={{width:292,height:160,margin:40}}><header className="tool-mirror-heading">协作办公室</header><ToolSurface mirrored={mirror} surfaceSize={{width:960,height:640}}><div id="scene" style={{width:'100%',height:'100%',background:'linear-gradient(45deg,#a6bbaa,#ddd0b5)',display:'grid',placeItems:'center'}}><span>协作办公室</span><input aria-label="保留内容" defaultValue="草稿"/></div></ToolSurface></div>};createRoot(document.getElementById('root')).render(<App/>);`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(out, "host.js"),
});
const server = createServer(async (req, res) => {
  try {
    let path = resolve(
      out,
      "." + new URL(req.url, "http://localhost").pathname,
    );
    if (path === out) path += "/index.html";
    if (!path.startsWith(out + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[
        extname(path)
      ] || "text/plain",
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
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.locator("#scene").waitFor();
  for (const [width, height] of [
    [292, 160],
    [390, 160],
    [220, 300],
    [292, 90],
  ]) {
    await page.locator(".tool-mirror-card").evaluate(
      (el, [w, h]) => {
        el.style.width = w + "px";
        el.style.height = h + "px";
      },
      [width, height],
    );
    await page.waitForFunction(() => {
      const v = document
          .querySelector(".tool-surface-viewport")
          .getBoundingClientRect(),
        s = document.querySelector("#scene").getBoundingClientRect();
      return (
        s.left <= v.left + 0.5 &&
        s.right >= v.right - 0.5 &&
        s.top <= v.top + 0.5 &&
        s.bottom >= v.bottom - 0.5 &&
        Math.abs(s.width / s.height - 1.5) < 0.01
      );
    });
  }
  await page.locator(".tool-mirror-card").evaluate((el) => {
    el.style.width = "390px";
    el.style.height = "160px";
  });
  await page.screenshot({ path: resolve(out, "mirror.png") });
  await page.locator("#scene").evaluate((el) => {
    window.__scene = el;
    el.querySelector("input").value = "未保存草稿";
  });
  await page.evaluate(() => window.__mirror(false));
  assert.equal(await page.locator("input").inputValue(), "未保存草稿");
  assert.equal(
    await page.locator("#scene").evaluate((el) => el === window.__scene),
    true,
  );
  await page.evaluate(() => window.__mirror(true));
  assert.equal(
    await page.locator("#scene").evaluate((el) => el === window.__scene),
    true,
  );
  console.log(
    "PASS 镜像在宽、窄、竖向和压缩卡片内等比居中铺满；展开/收起保留同一工具实例及草稿",
  );
} finally {
  await browser.close();
  server.close();
}
