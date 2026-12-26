import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const root = resolve("apps/web/dist");
const server = createServer(async (req, res) => {
  try {
    let file = resolve(
      root,
      "." + decodeURIComponent(new URL(req.url, "http://localhost").pathname),
    );
    if (!file.startsWith(root + "/") && file !== root) throw Error("path");
    if (file === root || !extname(file)) file = resolve(root, "index.html");
    const data = await readFile(file);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".glb": "model/gltf-binary",
        ".png": "image/png",
        ".svg": "image/svg+xml",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const checks = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const phase of ["first-load", "repeat-load"]) {
    let release;
    const ready = new Promise((r) => (release = r));
    await page.route("**/mascot/lumo.glb", async (route) => {
      await ready;
      await route.continue();
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.locator(".scene-loader").waitFor({ state: "visible" });
    assert.equal(await page.locator(".scene-fallback img").getAttribute("src"), null);
    assert.equal(await page.locator(".scene-fallback img").isVisible(), false);
    await page.screenshot({ path: `work/deploy/screenshots/website-${phase}-loading.png` });
    release();
    await page.locator(".lumo-scene[data-ready]").waitFor();
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".scene-loader")).display === "none" ||
        getComputedStyle(document.querySelector(".scene-fallback")).opacity === "0",
    );
    assert.equal(await page.locator(".scene-fallback img").getAttribute("src"), null);
    await page.unroute("**/mascot/lumo.glb");
    checks.push(`${phase}: spinner without transitional image`);
  }
  await page.goto(`${origin}/docs/guide`);
  await page.getByRole("heading", { name: "安装与连接 Agent", exact: true }).waitFor();
  await page
    .getByText("Hermes 在 macOS/Linux 可选择官方稳定版源码安装", { exact: false })
    .waitFor();
  assert.match(
    await page.locator(".docs-page article").innerText(),
    /有恢复时间时可按提示等待后重试，失败不会替换当前已安装版本/,
  );
  assert.match(
    await page.locator(".docs-page article").innerText(),
    /Windows 的 Claude Code 还可选择 WinGet/,
  );
  assert.match(
    await page.locator(".docs-page article").innerText(),
    /只有 Lumo 新装且包身份、版本、路径及文件摘要仍匹配时才提供卸载/,
  );
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await page.locator(".site-header").count(), 1, "guide duplicates site navigation");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      `guide overflows at ${width}px`,
    );
  }
  await page.screenshot({ path: "work/deploy/screenshots/website-agent-guide-mobile.png" });
  checks.push(
    "Agent installation guide: Hermes runtime, rate-limit recovery and responsive layout",
  );
  const fallback = await browser.newPage();
  await fallback.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type.includes("webgl") ? null : original.call(this, type, ...args);
    };
  });
  await fallback.goto(origin);
  await fallback.locator(".lumo-scene[data-fallback]").waitFor();
  await fallback.waitForFunction(
    () => document.querySelector(".scene-fallback img")?.naturalWidth > 0,
  );
  assert.equal(await fallback.locator(".scene-loader").isVisible(), false);
  checks.push("WebGL unavailable: valid fallback image, spinner removed");
  assert.deepEqual(errors, []);
  await writeFile(
    "work/website-loading-verification.json",
    JSON.stringify({ passed: true, checks, errors }, null, 2),
  );
  console.log("PASS", checks);
} finally {
  await browser.close();
  server.close();
}
