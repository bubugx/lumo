import { createServer } from "vite";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const output = resolve("work/feedback-overlay-20261115/browser");
await mkdir(output, { recursive: true });
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
});
await vite.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } }),
    errors = [],
    checks = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("lumo.onboarding.v1", "seen"));
  // A cold feedback import must never add a full-page loading panel to the flex shell.
  await page.route("**/components/Feedback.tsx*", async (route) => {
    await new Promise((r) => setTimeout(r, 500));
    await route.continue();
  });
  await page.goto(vite.resolvedUrls.local[0]);
  await page.getByRole("button", { name: "问题反馈", exact: true }).waitFor();
  for (const section of ["会话", "定时任务", "设置"]) {
    if (section !== "会话")
      await page
        .getByRole("navigation", { name: "主导航" })
        .getByRole("button", { name: section, exact: true })
        .click();
    await page.locator(".main-shell .panel-loading").waitFor({ state: "hidden" });
    const before = await page.evaluate(() => ({
      url: location.href,
      main: document.querySelector(".app-primary").getBoundingClientRect().toJSON(),
      current: document.querySelector("[aria-current=page]")?.getAttribute("aria-label"),
    }));
    await page.getByRole("button", { name: "问题反馈", exact: true }).click();
    for (let i = 0; i < 8; i++) {
      assert.deepEqual(
        await page.locator(".app-primary").boundingBox(),
        {
          x: before.main.x,
          y: before.main.y,
          width: before.main.width,
          height: before.main.height,
        },
        "feedback loading moved the original page",
      );
      await page.waitForTimeout(40);
    }
    const dialog = page.getByRole("dialog", { name: "问题反馈", exact: true });
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => location.href), before.url);
    assert.equal(
      await page.locator(".navigation-rail [aria-current=page]").getAttribute("aria-label"),
      before.current,
    );
    await dialog
      .getByPlaceholder("请描述遇到的问题、复现步骤，以及你期望的结果…")
      .fill("仅验证弹窗交互，不提交测试反馈。");
    await page.screenshot({ path: output + "/" + section + ".png" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.locator(".navigation-rail [aria-current=page]").getAttribute("aria-label"),
      before.current,
    );
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "问题反馈",
    );
    checks.push(section + "：原页及布局保持，关闭后焦点返回反馈入口");
  }
  assert.deepEqual(errors, []);
  await writeFile(
    output + "/result.json",
    JSON.stringify({ passed: true, checks, errors }, null, 2),
  );
  console.log("PASS", checks);
} finally {
  await browser.close();
  await vite.close();
}
