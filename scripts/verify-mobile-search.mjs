import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium, devices, webkit } from "playwright";
import assert from "node:assert/strict";
import { verifyMobileSearchNavigation } from "./lib/verify-mobile-search.mjs";
const root = resolve(process.env.LUMO_MOBILE_DIST || "apps/mobile/dist"),
  out = resolve(process.env.LUMO_SEARCH_OUTPUT || "work/mobile-search-20261115");
await mkdir(out, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const path = resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!path.startsWith(root + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".ttf": "font/ttf" }[extname(path)] ||
        "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const engine = process.env.LUMO_SEARCH_ENGINE || "chromium";
let browser;
try {
  browser = await (engine === "webkit" ? webkit : chromium).launch({
    headless: true,
    timeout: 15000,
    ...(engine === "chromium" ? { channel: "chrome" } : {}),
  });
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    ...(process.env.LUMO_MOBILE_IOS_WEB === "1" && { userAgent: devices["iPhone 13"].userAgent }),
    isMobile: true,
    hasTouch: true,
  });
  await context.addInitScript(() => {
    localStorage.setItem("lumo.telemetry", "false");
    localStorage.removeItem("lumo.pairing");
    localStorage.removeItem("lumo.devices");
  });
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.goto(process.env.LUMO_MOBILE_URL || `http://127.0.0.1:${server.address().port}`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "切换会话", exact: true }).click();
  await page.getByRole("button", { name: "搜索会话", exact: true }).click();
  const result = await verifyMobileSearchNavigation(page);
  // Verify keyboard changes never rescale the panel, and responsive centering survives rotation.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(300);
  const box = await page.getByTestId("mobile-search-page").boundingBox();
  assert.ok(
    Math.abs(box.x - (844 - 720) / 2) < 2 &&
      Math.abs(box.width - 720) < 2 &&
      Math.abs(box.height - 390) < 2,
  );
  await page.getByRole("button", { name: "取消搜索", exact: true }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector("[data-testid=mobile-search-page]")
        ?.getAttribute("data-search-state") === "closed",
  );
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(80);
  await page.screenshot({ path: out + "/search-return-" + engine + ".png" });
  assert.deepEqual(errors, []);
  await writeFile(
    out + "/" + (process.env.LUMO_MOBILE_URL ? "public" : "local") + "-" + engine + "-result.json",
    JSON.stringify(
      {
        ...result,
        engine,
        orientationPassed: true,
        runtimeErrors: errors,
        url: process.env.LUMO_MOBILE_URL || "local-export",
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log("PASS search navigation and responsive orientation: " + engine);
} finally {
  await browser?.close();
  server.close();
}
