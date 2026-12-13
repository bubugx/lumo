import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const out = resolve("work/tool-mirror");
await mkdir(out, { recursive: true });
await writeFile(
  resolve(out, "index.html"),
  '<link rel="stylesheet" href="host.css"><div id="root"></div><script src="host.js"></script>',
);
const pixels = new PNG({ width: 40, height: 90 });
for (let y = 0; y < pixels.height; y++)
  for (let x = 0; x < pixels.width; x++) {
    const colors = [
      [18, 96, 68],
      [49, 93, 168],
      [179, 70, 54],
      [189, 134, 27],
    ];
    const color = colors[(y >= pixels.height / 2 ? 2 : 0) + (x >= pixels.width / 2 ? 1 : 0)];
    pixels.data.set([...color, 255], (y * pixels.width + x) * 4);
  }
const pixelSource = "data:image/png;base64," + PNG.sync.write(pixels).toString("base64");
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{ToolSurface}from'./apps/desktop/src/components/ToolSurface';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const pixels=${JSON.stringify(pixelSource)};
function App(){const[mirror,setMirror]=useState(true),[size,setSize]=useState({width:960,height:640}),[kind,setKind]=useState('scene');window.__mirror=setMirror;window.__surface=setSize;window.__kind=setKind;return <div className="tool-mirror-card" style={{width:292,height:160,margin:40}}><header className="tool-mirror-heading">工具画面</header><ToolSurface mirrored={mirror} surfaceSize={size}><div id="scene" style={{width:'100%',height:'100%',background:'#126044',position:'relative'}}><input aria-label="保留内容" defaultValue="草稿" style={{position:'absolute',left:'45%',top:'45%',width:'10%',zIndex:1}}/>{kind==='plugin'?<div className="plugin-runtime-container"><div className="plugin-native-backdrop"><img src={pixels}/></div></div>:kind==='browser'?<img className="browser-pixel-mirror" src={pixels}/>:null}</div></ToolSurface></div>};createRoot(document.getElementById('root')).render(<App/>);`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(out, "host.js"),
});
const server = createServer(async (req, res) => {
  try {
    let path = resolve(out, "." + new URL(req.url, "http://localhost").pathname);
    if (path === out) path += "/index.html";
    if (!path.startsWith(out + "/")) throw Error();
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
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.locator("#scene").waitFor();
  const cards = [
    [292, 160],
    [390, 160],
    [220, 300],
    [292, 90],
  ];
  let cases = 0;
  for (const surface of [
    { width: 960, height: 640 },
    { width: 360, height: 1200 },
    { width: 1600, height: 300 },
    { width: 420, height: 240 },
  ]) {
    await page.evaluate((size) => window.__surface(size), surface);
    for (const [width, height] of cards) {
      await page.locator(".tool-mirror-card").evaluate(
        (el, [w, h]) => {
          el.style.width = w + "px";
          el.style.height = h + "px";
        },
        [width, height],
      );
      await page.waitForFunction(() => {
        const v = document.querySelector(".tool-surface-viewport").getBoundingClientRect(),
          s = document.querySelector("#scene").getBoundingClientRect();
        return (
          Math.abs(s.left - v.left) < 0.5 &&
          Math.abs(s.right - v.right) < 0.5 &&
          Math.abs(s.top - v.top) < 0.5 &&
          Math.abs(s.bottom - v.bottom) < 0.5
        );
      });
      for (const kind of ["plugin", "browser"]) {
        await page.evaluate((kind) => window.__kind(kind), kind);
        await page.locator("#scene img").evaluate((image) => image.decode());
        const png = PNG.sync.read(await page.locator(".tool-surface-viewport").screenshot());
        for (const [x, y, r, g, b] of [
          [0.1, 0.1, 18, 96, 68],
          [0.9, 0.1, 49, 93, 168],
          [0.1, 0.9, 179, 70, 54],
          [0.9, 0.9, 189, 134, 27],
        ]) {
          const offset = (Math.floor(y * png.height) * png.width + Math.floor(x * png.width)) * 4;
          const actual = [...png.data.subarray(offset, offset + 3)];
          assert.ok(
            actual.every((v, i) => Math.abs(v - [r, g, b][i]) <= 2),
            `${kind} ${JSON.stringify(surface)} in ${width}×${height}: corner ${x},${y} was ${actual}`,
          );
        }
        cases++;
      }
    }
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
  assert.equal(await page.locator("#scene").evaluate((el) => el === window.__scene), true);
  await page.evaluate(() => window.__mirror(true));
  assert.equal(await page.locator("#scene").evaluate((el) => el === window.__scene), true);
  console.log(
    `PASS ${cases} 个插件/网页镜像像素校验：完整画面铺满宽、窄、竖向和压缩卡片；展开/收起保留同一工具实例及草稿`,
  );
} finally {
  await browser.close();
  server.close();
}
