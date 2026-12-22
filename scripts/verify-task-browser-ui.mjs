import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const output = resolve(process.env.LUMO_TASK_BROWSER_QA_OUTPUT || "work/qa/task-browser");
await mkdir(output, { recursive: true });
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_TASK_BROWSER_QA_PORT || 15234),
    strictPort: true,
  },
  plugins: [
    {
      name: "task-browser-qa",
      enforce: "pre",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!request.url.startsWith("/qa/document")) return next();
          const name = new URL(request.url, "http://localhost").searchParams.get("name");
          response.setHeader("content-type", "text/html; charset=utf-8");
          response.end(
            `<!doctype html><title>任务文档</title><style>body{font:16px/1.8 system-ui;padding:20px;color:#333}</style><h1>任务链接文档</h1><p>${name}</p><p>这个页面在右侧工具浏览器打开，左侧继续显示任务管理。</p>`,
          );
        });
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx"))
          return `import ${JSON.stringify(resolve("scripts/fixtures/task-browser-main.tsx"))};`;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
            .replace(
              "  if (desktop) {",
              "  if (window.taskBrowserQA) return window.taskBrowserQA.invoke(command, args);\n  if (desktop) {",
            );
      },
    },
  ],
});
await vite.listen();
console.log("TASK_BROWSER_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  const checks = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const capture = (name) => page.screenshot({ path: join(output, `${name}.png`) });
  const detail = page.locator('.inbox-task-detail[aria-label="任务详情"]');
  const inspect = () =>
    page.evaluate(() => {
      const { hub, browser, dock, navigation } = window.taskBrowserQA;
      return {
        page: hub.getState().page,
        active: hub.getState().activeSession,
        taskSession: browser.getState().sessionId,
        tab: dock.getState().tabs.find((tab) => tab.id === dock.getState().activeId),
        navigation: [...navigation],
      };
    });
  const open = async (id) => {
    if (await detail.count()) {
      await page.mouse.move(55, 50);
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "detached" });
    }
    await page.locator(`[data-task-id="${id}"] .inbox-task-open`).click();
    await detail.waitFor();
    await detail.getByRole("button", { name: "任务", exact: true }).click();
  };
  const link = async (name, expectedName) => {
    await detail.getByRole("link", { name, exact: true }).click();
    const frame = page.frameLocator('.tool-pane:not([hidden]) iframe[title="工作区浏览器"]');
    await frame.getByText(expectedName, { exact: true }).waitFor();
    const state = await inspect();
    assert.equal(state.page, "inbox");
    assert.equal(state.active, "conversation");
    assert.ok(!state.navigation.includes("workbench"));
    await detail.waitFor();
    return state;
  };
  let passed = false;
  try {
    await page.goto(vite.resolvedUrls.local[0]);
    await page.locator('[data-task-id="linked"]').waitFor();
    await open("linked");
    await page.getByRole("button", { name: "任务记录", exact: true }).click();
    await detail.getByText("发现依据", { exact: true }).click();
    let state = await link("打开来源链接", "linked-source");
    assert.equal(state.taskSession, "linked-session");
    assert.equal(state.tab.sessionId, "linked-session");
    const firstTab = state.tab.id;
    await page.waitForTimeout(300);
    await capture("task-source-browser-light");
    state = await link("打开来源链接", "linked-source");
    assert.equal(state.tab.id, firstTab);
    checks.push(
      "Source links open in the task page with the owning task session, preserve the selected conversation and reuse an existing URL tab.",
    );

    await page
      .getByRole("button", { name: "任务", exact: true })
      .filter({ hasNot: page.locator("svg") })
      .click();
    await link("打开需求文档", "linked");
    await link("打开补充资料", "linked-note");
    await page.getByRole("button", { name: "最大化工具面板", exact: true }).click();
    await page.getByRole("button", { name: "退出最大化", exact: true }).click();
    assert.equal((await inspect()).page, "inbox");
    await detail.waitFor();
    await page.getByRole("button", { name: "收起工具面板", exact: true }).click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: /^恢复工具：/ }).click();
    assert.equal((await inspect()).page, "inbox");
    await link("打开需求文档", "linked");
    checks.push(
      "Task instruction and supplementary links keep the detail selected after maximize, restore and collapse/reopen.",
    );

    await page.evaluate(() =>
      window.taskBrowserQA.openBrowser(
        `${location.origin}/qa/document?name=agent`,
        "agent-tab",
        "linked-session",
        "agent",
      ),
    );
    assert.equal((await inspect()).tab.url.endsWith("name=linked"), true);
    await open("other");
    state = await link("打开需求文档", "other");
    assert.equal(state.taskSession, "other-session");
    await open("linked");
    state = await link("打开需求文档", "linked");
    assert.equal(state.taskSession, "linked-session");
    checks.push(
      "Different tasks retain separate browser contexts; an agent request cannot take over the task page.",
    );

    await page.evaluate(() => window.taskBrowserQA.theme.getState().set({ mode: "dark" }));
    await page.setViewportSize({ width: 1050, height: 740 });
    await page.waitForTimeout(300);
    await capture("task-browser-dark-narrow");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.getByRole("button", { name: "收起工具面板", exact: true }).click();
    await open("proposal");
    await detail.getByRole("textbox", { name: "任务名称", exact: true }).fill("未保存的任务名称");
    await page.getByRole("button", { name: "任务记录", exact: true }).click();
    await detail.getByText("发现依据", { exact: true }).click();
    state = await link("打开来源链接", "proposal-source");
    assert.equal(state.taskSession, "conversation");
    await detail.getByRole("button", { name: "任务", exact: true }).click();
    assert.equal(
      await detail.getByRole("textbox", { name: "任务名称", exact: true }).inputValue(),
      "未保存的任务名称",
    );
    checks.push(
      "An unexecuted task without a session also opens its link in place; narrow dark layout stays within the viewport.",
    );
    await page.evaluate(() => window.taskBrowserQA.hub.getState().update({ page: "workbench" }));
    await page.waitForFunction(
      () => window.taskBrowserQA.browser.getState().sessionId === undefined,
    );
    assert.equal((await inspect()).active, "conversation");
    await page.evaluate(() => window.taskBrowserQA.hub.getState().update({ page: "inbox" }));
    await page.waitForFunction(() => document.querySelector(".app-tools")?.hidden);
    checks.push(
      "Returning to conversations restores their tool context and a later task visit does not reopen an old task browser.",
    );
    assert.deepEqual(errors, []);
    passed = true;
  } catch (error) {
    await capture("task-browser-failure");
    throw error;
  } finally {
    await writeFile(
      join(output, "result.json"),
      JSON.stringify({ passed, checks, errors }, null, 2),
    );
    await browser.close();
    await vite.close();
  }
}
