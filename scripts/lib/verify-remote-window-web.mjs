import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

async function serve(directory) {
  const root = resolve(directory);
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://127.0.0.1").pathname;
      const file = resolve(root, path === "/" ? "index.html" : "." + path);
      if (!file.startsWith(root + "/")) throw Error("Invalid path");
      const types = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".png": "image/png", ".ttf": "font/ttf" };
      const body = await readFile(file);
      response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

export async function verifyRemoteWindowWeb({ output, phoneLink, desktopLink, seed, committed, stopped }) {
  const mobile = await serve("apps/mobile/dist");
  const desktop = await serve(join(output, "frontend"));
  const checks = [];
  const engines = process.env.LUMO_QA_PLAYWRIGHT
    ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
    : { webkit };
  const browsers = (process.env.LUMO_REMOTE_WINDOW_WEB_BROWSERS || "Chrome,WebKit,Desktop Chrome").split(",");
  try {
    for (const kind of browsers) {
      const phone = kind !== "Desktop Chrome";
      const browser = await (kind === "WebKit" ? engines.webkit.launch() : chromium.launch({ channel: "chrome" }));
      try {
        const page = await browser.newPage(phone ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(String(error)));
        seed(`web-${checks.length + 1}`);
        if (phone) {
          await page.addInitScript((link) => {
            localStorage.setItem("lumo.telemetry", "false");
            localStorage.setItem("lumo.pairing", link);
          }, phoneLink);
          await page.goto(mobile.origin);
        } else {
          await page.goto(desktop.origin + "/?controller=1");
          await page.waitForFunction(() => typeof window.__qaPair === "function");
          await page.evaluate((link) => window.__qaPair(link), desktopLink);
          await page.getByRole("button", { name: "查看远程审批" }).click();
        }
        if (phone) await page.getByRole("button", { name: "全屏查看审批窗口" }).click();
        const picture = page.locator(phone ? '[aria-label="电脑的 Lumo 审批窗口画面"]' : 'img[alt="电脑的 Lumo 审批窗口画面"]');
        await picture.waitFor({ state: "visible" });
        const original = await picture.boundingBox();
        assert(original && Math.abs(original.width / original.height - 16 / 9) < 0.03);
        const button = (name) => page.getByRole("button", { name, exact: true });
        if (phone) {
          const expand = button("展开远程操作");
          const collapse = button("收起远程操作");
          assert.equal(await button("允许一次").count(), 0);
          await page.screenshot({ path: join(output, `${kind}-collapsed.png`) });
          await expand.click();
          await collapse.waitFor();
          await page.screenshot({ path: join(output, `${kind}-portrait.png`) });
          await button("放大").click();
          await expand.waitFor();
          await page.waitForFunction((width) =>
            document.querySelector('[aria-label="电脑的 Lumo 审批窗口画面"]').getBoundingClientRect().width > width,
            original.width,
          );
          await expand.click();
          await button("适应屏幕").click();
          await page.setViewportSize({ width: 844, height: 390 });
          await page.waitForFunction((height) =>
            document.querySelector('[aria-label="电脑的 Lumo 审批窗口画面"]').getBoundingClientRect().height > height,
            original.height,
          );
          await expand.click();
          await page.screenshot({ path: join(output, `${kind}-landscape.png`) });
          if (kind === "WebKit") {
            await page.touchscreen.tap(24, 90);
            await expand.waitFor();
            const box = await picture.boundingBox();
            await page.touchscreen.tap(box.x + box.width * 264 / 960, box.y + box.height * 463 / 540);
          } else {
            const center = await collapse.boundingBox();
            await page.touchscreen.tap(center.x + center.width / 2 + 116, center.y + center.height / 2 - 16);
          }
          await committed(checks.length + 1);
          await expand.click();
          await button("退出全屏").click();
          await picture.waitFor({ state: "hidden" });
        } else {
          assert.equal(await page.getByRole("dialog").count(), 0);
          await page.getByRole("navigation", { name: "设置分类" }).waitFor({ state: "hidden" });
          await button("暂停画面").press("Enter");
          await picture.waitFor({ state: "hidden" });
          await stopped("desktop");
          await button("审批列表").click();
          await page.getByRole("heading", { name: "待处理审批" }).waitFor();
          await button("查看画面").click();
          await picture.waitFor({ state: "visible" });
          await button("放大").click();
          await page.waitForFunction((width) =>
            document.querySelector('img[alt="电脑的 Lumo 审批窗口画面"]').getBoundingClientRect().width > width,
            original.width,
          );
          await button("适应屏幕").click();
          await page.screenshot({ path: join(output, "desktop.png") });
          await button("允许一次").click();
          await committed(checks.length + 1);
          await button("返回设备").click();
          await picture.waitFor({ state: "hidden" });
          await button("查看远程审批").waitFor();
          await page.getByRole("navigation", { name: "设置分类" }).waitFor({ state: "visible" });
        }
        await stopped(phone ? "phone" : "desktop");
        assert.deepEqual(errors, []);
        checks.push({
          browser: kind,
          viewportRotation: phone,
          approvalVia: phone ? (kind === "WebKit" ? "image" : "wheel") : "toolbar",
          exitCleansView: true,
        });
        console.log(`PASS remote approval window ${kind}`);
      } finally {
        await browser.close();
      }
    }
    return checks;
  } finally {
    await mobile.close();
    await desktop.close();
  }
}
