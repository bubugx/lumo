import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { build, preview } from "vite";

const output = resolve(process.env.LUMO_ONBOARDING_QA_OUTPUT || "work/qa/onboarding");
const frontend = await mkdtemp(join(tmpdir(), "lumo-onboarding-"));
await mkdir(output, { recursive: true });
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "error",
  build: { outDir: frontend, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "onboarding-browser-preview",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "export const desktop = isLumoDesktop();",
            "export const desktop = false;",
          );
      },
    },
  ],
});
const server = await preview({
  root: resolve("apps/desktop"),
  configFile: false,
  build: { outDir: frontend },
  preview: { host: "127.0.0.1", port: 0, strictPort: true },
});
const origin = server.resolvedUrls.local[0];
console.log("ONBOARDING_QA_URL " + origin);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(12000);
await page.addInitScript(() => localStorage.setItem("lumo.telemetry", "false"));
const errors = [],
  checks = [],
  layouts = [];
page.on("pageerror", (error) => errors.push(error.message));
const guide = page.getByRole("dialog");
const dots = () => guide.getByRole("group", { name: "引导步骤" }).getByRole("button");
const button = (name) => guide.getByRole("button", { name, exact: true });
const steps = ["welcome", "workbench", "team", "automation", "devices", "import"];
let passed = false;
try {
  await page.goto(origin);
  await page.locator(".onboarding.step-welcome").waitFor();
  assert.equal(await dots().count(), 6);
  assert(await guide.evaluate((element) => element.contains(document.activeElement)));
  for (const [index, step] of steps.entries()) {
    await page.locator(".onboarding.step-" + step).waitFor();
    assert.equal(await dots().nth(index).getAttribute("aria-current"), "step");
    assert.equal(await button("开始使用 Lumo").count(), index === 5 ? 1 : 0);
    if (index < 5) await button(index === 0 ? "认识 Lumo" : "继续").click();
  }
  checks.push("First launch walks through all six steps; completion appears only on the last step");

  await button("上一步").click();
  await page.locator(".onboarding.step-devices").waitFor();
  await button("继续").click();
  await button("历史会话").click();
  await button("资源配置").click();
  await guide.getByRole("combobox", { name: "导入来源 Agent", exact: true }).waitFor();
  checks.push("Back navigation and both existing import tabs remain available on step six");

  await button("开始使用 Lumo").click();
  await page.locator(".onboarding").waitFor({ state: "detached" });
  await page.reload();
  await page.getByRole("button", { name: "设置", exact: true }).waitFor();
  assert.equal(await page.locator(".onboarding").count(), 0);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "查看引导", exact: true }).click();
  await page.locator(".onboarding.step-welcome").waitFor();
  checks.push(
    "Finishing keeps the first-launch marker; General settings reopens the updated guide",
  );

  for (const [index, text] of [
    [0, "添加项目"],
    [0, "@lumo"],
    [1, "Design"],
    [1, "Word、PPT、Excel"],
    [2, "任务看板"],
    [2, "已安排的工作"],
    [3, "退出或休眠后不会继续执行"],
    [4, "文件不会自动同步"],
    [4, "手机扫码连接"],
    [5, "A2A Agent"],
    [5, "历史会话"],
  ]) {
    await dots().nth(index).click();
    assert((await page.locator(".onboarding-content").innerText()).includes(text));
  }
  checks.push(
    "Project setup, concierge dispatch, A2A, import, and device/schedule conditions are explained",
  );

  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [theme, width, height] of [
    ["light", 1440, 900],
    ["dark", 1050, 700],
    ["light", 650, 800],
    ["light", 900, 550],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    for (const [index, step] of steps.entries()) {
      await dots().nth(index).click();
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const layout = await page.locator(".onboarding").evaluate((element) => {
        const footer = element.querySelector(".onboarding-footer").getBoundingClientRect();
        const content = element.querySelector(".onboarding-content");
        return {
          viewport: innerWidth,
          scroll: document.documentElement.scrollWidth,
          contentWidth: content.clientWidth,
          contentScroll: content.scrollWidth,
          footerTop: footer.top,
          footerBottom: footer.bottom,
          animations: element.getAnimations({ subtree: true }).length,
        };
      });
      assert(layout.scroll <= width + 1, JSON.stringify({ step, theme, layout }));
      assert(
        layout.contentScroll <= layout.contentWidth + 1,
        JSON.stringify({ step, theme, layout }),
      );
      assert(layout.footerTop >= 0 && layout.footerBottom <= height + 1);
      assert.equal(layout.animations, 0);
      await page.screenshot({ path: join(output, `${theme}-${width}-${step}.png`) });
      layouts.push({ step, theme, width, height, ...layout });
    }
  }
  checks.push(
    "All six steps fit light, dark, narrow, and short windows; system reduced motion works",
  );

  await page.keyboard.press("Escape");
  await page.locator(".onboarding").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "查看引导", exact: true }).click();
  await button("跳过引导").click();
  await page.locator(".onboarding").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  checks.push("Escape and Skip close the guide without page errors");
  passed = true;
} finally {
  if (!passed) await page.screenshot({ path: join(output, "failure.png") }).catch(() => {});
  const report = { passed, checks, layouts, errors, frontend, nativeBridge: false };
  await writeFile(join(output, "verification.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed, checks, layouts: layouts.length, errors }, null, 2));
  await context.close();
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
