// Real settings UI/store; browser persistence, with a controlled storage-failure case.
import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const index = process.argv.indexOf("--output");
assert(index >= 0 && process.argv[index + 1], "Pass --output <directory>");
const output = resolve(process.argv[index + 1]);
await mkdir(output, { recursive: true });
const dist = await mkdtemp(join(tmpdir(), "lumo-skydive-settings-ui-"));
const source = `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{PluginPermissions}from'./components/PluginPermissions';import{useHub}from'./lib/store';import{call}from'./lib/bridge';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const initial={id:'lumo.skydive',enabled:true,path:'/isolated/qa',manifest:{id:'lumo.skydive',name:'Skydive',version:'0.1.2',apiVersion:1,permissions:['computer.control']}};
const loaded=await call('load_state');useHub.setState({plugins:loaded?.plugins||[initial],ready:true});
let failSave=false;const setItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(failSave&&key==='lumo-preview')throw Error('QA storage unavailable');return setItem.call(this,key,value)};
window.skydiveQa={settings:()=>useHub.getState().plugins[0].settings,failSave:value=>failSave=value,enabled:value=>useHub.getState().update({plugins:useHub.getState().plugins.map(p=>({...p,enabled:value}))})};
function App(){const[open,setOpen]=useState(true);const[other,setOther]=useState(false);const plugin=useHub(s=>s.plugins[0]);return <main style={{padding:24,maxWidth:960,margin:'auto'}}><h1>已安装插件</h1><p>Skydive · 原生电脑操作</p><button onClick={()=>{setOther(false);setOpen(true)}}>权限与设置</button><button onClick={()=>{setOther(true);setOpen(true)}}>其他插件权限</button>{open&&<PluginPermissions plugin={other?{...plugin,id:'qa.other',manifest:{...plugin.manifest,id:'qa.other',name:'其他插件'}}:plugin} onClose={()=>setOpen(false)} onChangeEnabled={enabled=>window.skydiveQa.enabled(enabled)}/>}</main>}
createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: dist, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "skydive-settings-qa-entry",
      enforce: "pre",
      transform(_code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = join(dist, path === "/" ? "index.html" : path);
    assert(file.startsWith(dist + "/"));
    const data = await readFile(file);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
  args: ["--no-proxy-server"],
});
const context = await browser.newContext({
  viewport: { width: 1100, height: 820 },
  recordVideo: { dir: join(output, "recording"), size: { width: 1100, height: 820 } },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const checks = [];
const buttonContrast = [];
const toggle = () => page.getByRole("switch", { name: "仅后台执行" });
const checked = async (value) =>
  assert.equal(await toggle().getAttribute("aria-checked"), String(value));
async function checkButtonTheme(theme) {
  await page.mouse.move(1, 1);
  const samples = await page.evaluate(async (theme) => {
    const button = [...document.querySelectorAll(".modal-actions > button")].find(
      (element) => element.textContent === "关闭",
    );
    if (!button) throw Error("Close button missing");
    const luminance = (color) => {
      const channels = color
        .match(/[\d.]+/g)
        .slice(0, 3)
        .map(Number)
        .map((value) => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    void getComputedStyle(button).color;
    document.documentElement.dataset.theme = theme;
    const start = performance.now();
    const samples = [];
    do {
      const style = getComputedStyle(button);
      const a = luminance(style.color),
        b = luminance(style.backgroundColor);
      samples.push({
        at: performance.now() - start,
        color: style.color,
        background: style.backgroundColor,
        contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
      });
      await new Promise(requestAnimationFrame);
    } while (performance.now() - start < 180);
    return samples;
  }, theme);
  const button = page.getByRole("button", { name: "关闭", exact: true });
  assert(await button.isEnabled());
  const minimum = Math.min(...samples.map((sample) => sample.contrast));
  buttonContrast.push({ theme, minimum, samples });
  assert(minimum >= 4.5, `Close button lost contrast during ${theme} switch: ${minimum}`);
  await button.hover();
  await page.waitForTimeout(160);
  const hover = await button.evaluate((element) => ({
    background: getComputedStyle(element).backgroundColor,
    color: getComputedStyle(element).color,
  }));
  await button.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(160);
  const focus = await button.evaluate((element) => ({
    focused: document.activeElement === element,
    visible: element.matches(":focus-visible"),
    boxShadow: getComputedStyle(element).boxShadow,
  }));
  assert(focus.focused && focus.visible && focus.boxShadow !== "none");
  buttonContrast.at(-1).hover = hover;
  buttonContrast.at(-1).focus = focus;
  await page.mouse.move(1, 1);
  await page.waitForTimeout(160);
}
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("dialog", { name: "插件权限与设置" }).waitFor();
  await checked(false);
  await page.screenshot({ path: join(output, "settings-default-off.png") });
  checks.push("Missing setting defaults to off in the real component");
  await toggle().click();
  await page.getByRole("status").filter({ hasText: "已开启" }).waitFor();
  await checked(true);
  assert.equal(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("lumo-preview")).plugins[0].settings.backgroundOnly,
    ),
    true,
  );
  const firstRevision = await page.evaluate(
    () => window.skydiveQa.settings().backgroundOnlyRevision,
  );
  assert(firstRevision);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "权限与设置", exact: true }).click();
  await checked(true);
  await page.reload();
  await toggle().waitFor();
  await checked(true);
  checks.push("Enable is persisted through the production store, close/reopen and reload");
  await page.screenshot({ path: join(output, "settings-enabled.png") });
  await page.evaluate(() => window.skydiveQa.failSave(true));
  await toggle().click();
  await page.getByRole("status").filter({ hasText: "设置保存失败" }).waitFor();
  await checked(true);
  assert.equal(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("lumo-preview")).plugins[0].settings.backgroundOnly,
    ),
    true,
  );
  checks.push("A real storage failure reports the error and rolls back the pending choice");
  await page.screenshot({ path: join(output, "settings-save-error.png") });
  await page.evaluate(() => window.skydiveQa.failSave(false));
  await toggle().click();
  await page.getByRole("status").filter({ hasText: "已关闭" }).waitFor();
  await checked(false);
  assert.notEqual(
    await page.evaluate(() => window.skydiveQa.settings().backgroundOnlyRevision),
    firstRevision,
  );
  await page.reload();
  await toggle().waitFor();
  await checked(false);
  checks.push("Disable persists and each toggle receives a new setting revision");
  await toggle().click();
  await page.getByRole("status").filter({ hasText: "已开启" }).waitFor();
  await page.evaluate(() => window.skydiveQa.enabled(false));
  await page
    .getByText("启用 Skydive 后才能执行后台输入；当前设置仍会阻止前台兜底。", { exact: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 760 });
  await checkButtonTheme("dark");
  await checkButtonTheme("light");
  await page.screenshot({ path: join(output, "settings-narrow-light.png") });
  await checkButtonTheme("dark");
  const box = await page.getByRole("dialog").boundingBox();
  assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 760);
  assert(await toggle().isVisible());
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(output, "settings-disabled-plugin-narrow-dark.png") });
  checks.push("Disabled-plugin guidance and narrow dark dialog remain accessible without overflow");
  checks.push(
    "Close button stays enabled and readable throughout both theme switches, hover and focus",
  );
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "其他插件权限", exact: true }).click();
  assert.equal(await toggle().count(), 0);
  checks.push("Other plugins have no Skydive-specific setting");
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "ui-results.json"),
    JSON.stringify(
      {
        passed: true,
        checks,
        buttonContrast,
        previewDist: dist,
        browserErrors: errors,
        engine:
          "Chrome; real PluginPermissions + SkydiveSettings + Zustand save + browser persistence",
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log("SKYDIVE_SETTINGS_UI_PASS", checks.length);
} finally {
  const video = page.video();
  await context.close();
  await video?.saveAs(join(output, "settings-demo.webm"));
  await browser.close();
  await new Promise((done) => server.close(done));
}
