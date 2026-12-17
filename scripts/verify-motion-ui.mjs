import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium, webkit } from "playwright";

const url = process.env.LUMO_MOTION_URL || "http://127.0.0.1:1438";
const output = resolve(process.env.LUMO_MOTION_OUTPUT || "work/qa/motion");
const engine = process.env.LUMO_MOTION_ENGINE || "chromium";
await mkdir(output, { recursive: true });
const browser = await (engine === "webkit" ? webkit : chromium).launch(
  engine === "webkit" ? {} : { channel: "chrome" },
);
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  recordVideo: { dir: output, size: { width: 1440, height: 940 } },
});
const page = await context.newPage();
page.setDefaultTimeout(12_000);
const errors = [],
  checks = [],
  samples = {};
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript(() => {
  localStorage.setItem("lumo.onboarding.v1", "seen");
  localStorage.setItem(
    "lumo-preview",
    JSON.stringify({
      version: 1,
      agentStateVersion: 1,
      agents: [],
      profiles: [],
      roles: [],
      resources: [],
      plugins: [],
      workspaces: [],
      sessions: [
        {
          id: "motion-qa",
          name: "工作台平滑过渡验收",
          workspaceId: "",
          agentId: "codex",
          profileId: "",
          mode: "single",
          roleIds: [],
          nativeIds: {},
          status: "idle",
          created: 1,
          messages: [
            {
              id: "question",
              role: "user",
              name: "你",
              status: "completed",
              time: 1,
              blocks: [
                {
                  id: "question-text",
                  type: "text",
                  text: "请让右侧工具栏展开、折叠和尺寸变化更平滑，并确认会话内容跟随布局连续移动。",
                },
              ],
            },
            {
              id: "answer",
              role: "assistant",
              name: "Lumo",
              status: "completed",
              time: 2,
              blocks: [
                {
                  id: "answer-text",
                  type: "text",
                  text: "已为工作台补充统一的平滑过渡。\n\n- 工具面板与会话区域连续调整尺寸。\n- 侧栏展开、页面切换与按钮状态自然衔接。\n- 拖拽保持跟手，减少动态效果设置立即生效。\n\n这段会话用于检查动画过程中的文字换行、滚动位置和输入草稿是否保持正常。",
                },
              ],
            },
          ],
        },
      ],
      activeSession: "motion-qa",
      activeWorkspace: "",
      page: "workbench",
      petEnabled: false,
      sidebarCollapsed: false,
      activityFloatEnabled: false,
      toolWidth: 480,
    }),
  );
});
const check = (name) => {
  checks.push(name);
  console.log("PASS " + name);
};
const settle = () => page.waitForTimeout(330);
const button = (name) => page.getByRole("button", { name, exact: true });
async function measure(name, target, trigger, property = "width") {
  const values = await target.evaluate(
    async (element, { selector, property }) => {
      const read = () => element.getBoundingClientRect()[property];
      const values = [{ t: 0, value: read() }];
      const start = performance.now();
      document.querySelector(selector).click();
      while (performance.now() - start < 380) {
        await new Promise(requestAnimationFrame);
        values.push({ t: performance.now() - start, value: read() });
      }
      return values;
    },
    { selector: trigger, property },
  );
  samples[name] = values;
  const first = values[0].value,
    last = values.at(-1).value;
  assert(Math.abs(last - first) > 50, name + ": layout must change");
  assert(
    values.filter((v) => v.value > Math.min(first, last) + 2 && v.value < Math.max(first, last) - 2)
      .length >= 3,
    name + ": requires intermediate frames",
  );
  check(name);
}
let passed = false;
try {
  await page.goto(url);
  await button("展开工具面板").waitFor();
  await settle();
  await button("关闭提示")
    .click()
    .catch(() => {});
  const main = page.locator(".main-shell");
  const draft = page.getByRole("textbox", { name: "任务输入", exact: true });
  await draft.fill("这段输入草稿应在面板切换后保持完整。");
  await measure(
    "right panel opens continuously with conversation",
    main,
    '[aria-label="展开工具面板"]',
  );
  await page.screenshot({ path: join(output, `expanded-${engine}.png`) });
  await measure(
    "right panel collapses continuously with conversation",
    main,
    '[aria-label="收起工具面板"]',
  );
  await measure("session sidebar collapses continuously", main, '[title="收起侧边栏"]', "x");
  assert(await page.locator(".session-sidebar-content").evaluate((el) => el.inert));
  await measure("session sidebar expands continuously", main, '[title="展开侧边栏"]', "x");
  await button("展开工具面板").click();
  await settle();
  await measure(
    "maximize interpolates tool width",
    page.locator(".app-tools-layout"),
    '[aria-label="最大化工具面板"]',
  );
  assert(await main.evaluate((el) => el.inert));
  await page.screenshot({ path: join(output, `maximized-${engine}.png`) });
  await measure(
    "restore interpolates tool width",
    page.locator(".app-tools-layout"),
    '[aria-label="退出最大化"]',
  );
  assert(!(await main.evaluate((el) => el.inert)));
  const handle = page.getByRole("separator", { name: "调整工具面板宽度" });
  const rect = await handle.boundingBox();
  const startWidth = await page.locator(".app-tools-layout").evaluate((el) => el.clientWidth);
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 100);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 - 80, rect.y + 100, { steps: 10 });
  assert.equal(
    await page
      .locator(".app-tools-layout")
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    "0s",
  );
  const draggedWidth = await page.locator(".app-tools-layout").evaluate((el) => el.clientWidth);
  assert(Math.abs(draggedWidth - startWidth - 80) < 3);
  await page.mouse.up();
  assert.equal(await page.locator(".resize-shield").count(), 0);
  check("pointer resize tracks cursor and cleans up");
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await settle();
  assert(
    Math.abs(
      (await page.locator(".app-tools-layout").evaluate((el) => el.clientWidth)) -
        draggedWidth -
        16,
    ) < 3,
  );
  check("keyboard resize settles at requested size");
  await button("收起工具面板").click();
  await page.waitForTimeout(50);
  assert(
    !(await page.locator(".app-tools").evaluate((el) => el.classList.contains("is-floating"))),
  );
  assert(await page.locator(".dock-header").isVisible());
  check("tool content stays docked during collapse");
  await button("展开工具面板").click();
  await page.waitForTimeout(50);
  await button("收起工具面板").click();
  await settle();
  assert.equal(await page.locator(".app-tools-layout").evaluate((el) => el.clientWidth), 0);
  assert(await page.locator(".app-tools").evaluate((el) => el.classList.contains("is-floating")));
  check("rapid reversal settles without stale state");
  await button("展开工具面板").click();
  await settle();
  await button("收起工具面板").click();
  await page.waitForTimeout(50);
  await page.evaluate(() => (document.documentElement.dataset.motion = "reduce"));
  await page.waitForTimeout(40);
  assert(await page.locator(".app-tools").evaluate((el) => el.classList.contains("is-floating")));
  assert.equal(await page.locator(".app-tools-layout").evaluate((el) => el.clientWidth), 0);
  await page.evaluate(() => delete document.documentElement.dataset.motion);
  check("reducing motion during collapse finishes tool handoff");
  assert((await draft.innerText()).includes("这段输入草稿应在面板切换后保持完整。"));
  assert(
    await page.getByText("这段会话用于检查动画过程中的文字换行", { exact: false }).isVisible(),
  );
  check("conversation content and draft survive panel transitions");
  await button("设置").click();
  await page.locator(".settings-page-body").waitFor();
  await settle();
  const settingsButton = page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "团队角色", exact: true });
  const entering = await settingsButton.evaluate(async (el) => {
    el.click();
    await new Promise(requestAnimationFrame);
    return document
      .querySelector(".settings-page-body")
      .getAnimations()
      .map((a) => a.animationName);
  });
  assert(entering.includes("lumo-page-enter"));
  check("settings category animates after selection");
  await settle();
  await page.screenshot({ path: join(output, `settings-${engine}.png`) });
  await button("任务").click();
  const board = page.locator(".task-board-page");
  await board.waitFor();
  await settle();
  await measure(
    "task sidebar collapses continuously",
    page.locator(".inbox-management-sidebar"),
    '[aria-label="收起任务导航"]',
  );
  await page.getByRole("button", { name: /展开任务导航/ }).click();
  await settle();
  await page.screenshot({ path: join(output, `tasks-${engine}.png`) });
  await page.setViewportSize({ width: 650, height: 900 });
  await settle();
  await measure(
    "narrow task navigation has intermediate slide frames",
    page.locator(".inbox-management-sidebar"),
    '[aria-label="收起任务导航"]',
    "x",
  );
  assert.equal(
    await page
      .locator(".inbox-management-sidebar")
      .evaluate((el) => getComputedStyle(el).visibility),
    "hidden",
  );
  assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
  check("narrow task navigation slides away without document overflow");
  await page.setViewportSize({ width: 1440, height: 940 });
  await button("会话").click();
  await settle();
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator(".app-tools-layout")
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    "0s",
  );
  await button("展开工具面板").click();
  await page.waitForTimeout(40);
  assert.equal(
    await page.locator(".app-tools-layout").evaluate((el) => el.clientWidth),
    Math.round(draggedWidth + 16),
  );
  assert.equal(
    await main.evaluate(
      (el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length,
    ),
    0,
  );
  check("system reduced motion skips animation and keeps controls functional");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => (document.documentElement.dataset.motion = "reduce"));
  assert.equal(
    await page
      .locator(".app-tools-layout")
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    "0s",
  );
  check("application reduced motion policy is respected");
  await page.evaluate(() => delete document.documentElement.dataset.motion);
  await button("文件与变更").click();
  const files = page.locator(".workspace-file-sidebar");
  await files.waitFor();
  await settle();
  await measure("file sidebar collapses continuously", files, '[aria-label="折叠文件列表"]');
  await measure("file sidebar expands continuously", files, '[aria-label="展开文件列表"]');
  await page.route("**/motion-preview.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<html><body style="font:24px sans-serif;padding:40px"><h1>工具实时预览</h1><p>折叠后保留完整视口和当前页面。</p><script>window.motionInstance=crypto.randomUUID()</script></body></html>',
    }),
  );
  await button("新建标签页").click();
  await page
    .getByRole("textbox", { name: "浏览器地址", exact: true })
    .fill(url + "/motion-preview.html");
  await page.getByRole("textbox", { name: "浏览器地址", exact: true }).press("Enter");
  const iframe = page.locator(".tool-pane:not([hidden]) iframe");
  await iframe.waitFor();
  await page
    .frameLocator(".tool-pane:not([hidden]) iframe")
    .getByRole("heading", { name: "工具实时预览" })
    .waitFor();
  const instance = await iframe.evaluate((el) => el.contentWindow.motionInstance);
  await button("收起工具面板").click();
  await settle();
  assert(
    await page.locator(".tool-scaled-mirror").evaluate((el) => parseFloat(el.style.width) >= 320),
  );
  assert.equal(await iframe.evaluate((el) => el.contentWindow.motionInstance), instance);
  await page.screenshot({ path: join(output, `mirror-${engine}.png`) });
  await button("展开工具面板").click();
  await settle();
  assert.equal(await iframe.evaluate((el) => el.contentWindow.motionInstance), instance);
  check("live mirror retains expanded viewport and iframe instance across collapse");
  await page.evaluate(() => {
    delete document.documentElement.dataset.motion;
    document.documentElement.dataset.theme = "dark";
  });
  await settle();
  await page.screenshot({ path: join(output, `dark-${engine}.png`) });
  assert.deepEqual(errors, []);
  check("no uncaught page errors");
  passed = true;
} finally {
  if (!passed)
    await page.screenshot({ path: join(output, `failure-${engine}.png`) }).catch(() => {});
  const video = page.video();
  await context.close();
  await video.saveAs(join(output, `motion-${engine}.webm`));
  await video.delete();
  await writeFile(
    join(output, `report-${engine}.json`),
    JSON.stringify(
      {
        passed,
        engine,
        url,
        checkedAt: new Date().toISOString(),
        checks,
        samples,
        errors,
      },
      null,
      2,
    ),
  );
  await browser.close();
}
