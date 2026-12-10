import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";

// Production Expo export connected to the actual native host, no RPC adapters.
export async function verifyRemoteMobile({
  link,
  output,
  pass,
  stopHost,
  startHost,
}) {
  const root = resolve("apps/mobile/dist");
  const server = createServer(async (req, res) => {
    try {
      let path = resolve(
        root,
        "." + new URL(req.url, "http://localhost").pathname,
      );
      if (path !== root && !path.startsWith(root + "/")) throw Error("path");
      if (path === root) path = join(root, "index.html");
      res.setHeader(
        "Content-Type",
        {
          ".js": "text/javascript",
          ".html": "text/html",
          ".ttf": "font/ttf",
          ".css": "text/css",
        }[extname(path)] || "application/octet-stream",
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
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    await context.addInitScript((link) => {
      localStorage.setItem("lumo.telemetry", "false");
      if (!localStorage.getItem("remote-qa-seeded")) {
        localStorage.setItem("lumo.pairing", link);
        localStorage.setItem("remote-qa-seeded", "true");
      }
    }, link);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = `http://127.0.0.1:${server.address().port}/`;
    const button = (name) => page.getByRole("button", {name, exact: true});
    const composer = page.getByRole("textbox", {name: "任务消息", exact: true});
    const openAvailability = async () => {
      await button("更多").click();
      await button("远程可用性").click();
    };
    const submit = async (text) => {
      await button("新建会话").click();
      await button("会话模式").click();
      await button("后台执行").click();
      await button("选择项目").click();
      await page.getByRole("dialog", {name: "选择面板", exact: true})
        .getByText("隔离验收项目", {exact: true}).click();
      await composer.fill(text);
      await button("发送消息").click();
      await page.getByText(text, {exact: true}).waitFor();
    };
    await page.goto(ui);
    await submit("从手机页面提交的后台工作");
    await page.getByText("RECOVERY_COMPLETE", {exact: true}).first().waitFor();
    await page.screenshot({path: join(output, "mobile-background-conversation.png")});
    pass("手机生产页面从会话发送后台任务，通过真实中继显示完成结果");

    await submit("APPROVE_REMOTE");
    await page.getByText("echo REMOTE_APPROVAL", {exact: true}).first().waitFor();
    await button("允许").last().click();
    await page.getByText("REMOTE_APPROVAL_ACCEPTED", {exact: true}).first().waitFor();

    await submit("ASK_REMOTE");
    await page.getByLabel("选择这次任务的执行方式", {exact: true}).fill("仅验证");
    await button("提交回答").last().click();
    await page.getByText("REMOTE_ANSWER:仅验证", {exact: true}).first().waitFor();
    const taskUrl = page.url();
    pass("手机会话展示审批命令和问题，真实子进程收到允许决定与回答");
    await page.goto(ui);
    await openAvailability();
    const toggle = page.getByRole("switch", {
      name: "接电时保持远程可用",
      exact: true,
    });
    await toggle.click();
    await page.waitForFunction(() => {
      const el = document.querySelector(
        'input[aria-label="接电时保持远程可用"]',
      );
      return el && !el.checked && !el.disabled;
    });
    await toggle.click();
    await page.waitForFunction(() => {
      const el = document.querySelector(
        'input[aria-label="接电时保持远程可用"]',
      );
      return el && el.checked && !el.disabled;
    });
    await page
      .getByText("后台运行中 · 可以熄屏和锁屏", { exact: true })
      .waitFor();
    pass("手机开关可修改真实电脑的电源保护配置");
    for (const [width, height] of [
      [375, 667],
      [430, 932],
      [852, 393],
    ]) {
      await page.setViewportSize({ width, height });
      await page
        .getByText("离开电脑后工作", { exact: true })
        .scrollIntoViewIfNeeded();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        "horizontal page overflow",
      );
      await page.screenshot({
        path: join(output, `mobile-${width}x${height}.png`),
        fullPage: true,
      });
    }
    pass("手机页面在小屏、大屏和横屏均可操作且无页面水平溢出");
    await stopHost();
    await page
      .getByText("以下为上次在线配置，不代表电脑当前状态。", { exact: true })
      .waitFor();
    assert(await toggle.isDisabled());
    assert(
      await page
        .getByRole("button", { name: "唤醒电脑", exact: true })
        .isDisabled(),
    );
    await page.reload();
    await openAvailability();
    await page
      .getByText("以下为上次在线配置，不代表电脑当前状态。", { exact: true })
      .waitFor();
    await page
      .getByText("离开电脑后工作", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(output, "mobile-offline.png"),
      fullPage: true,
    });
    pass("手机离线和刷新后保留设备配置，并明确禁用无桥接器的唤醒");
    await startHost();
    await page.goto(taskUrl);
    await page.getByText("REMOTE_ANSWER:仅验证", { exact: true }).first().waitFor({ timeout: 60000 });
    assert.deepEqual(errors, []);
    pass("手机页面在电脑重启后自动恢复连接和原生任务历史，无 JS 页面异常");
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}
