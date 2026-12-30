import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const output = resolve(process.env.LUMO_TASK_MANAGEMENT_QA_OUTPUT || "work/qa/task-management");
await mkdir(output, { recursive: true });
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_TASK_MANAGEMENT_QA_PORT || 1503),
    strictPort: true,
  },
  plugins: [
    {
      name: "task-management-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx"))
          return `import ${JSON.stringify(resolve("scripts/fixtures/task-management-main.tsx"))};`;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
            .replace(
              "  if (desktop) {",
              "  if (window.taskManagementQA) return window.taskManagementQA.invoke(command, args);\n  if (desktop) {",
            );
      },
    },
  ],
});
await vite.listen();
const address = vite.resolvedUrls.local[0];
console.log("TASK_MANAGEMENT_QA_URL " + address);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: output, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage(),
    checks = [],
    errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => errors.push(error.message));
  const capture = (name, options = {}) =>
    page.screenshot({ path: join(output, name + ".png"), ...options });
  const card = page.locator('[data-task-id="delete-task"]');
  const recycle = page.locator("[data-board-delete]");
  const dragTo = async (card, target) => {
    const source = await card.boundingBox();
    const destination = await target.boundingBox();
    await page.mouse.move(source.x + 35, source.y + 25);
    await page.mouse.down();
    await page.mouse.move(destination.x + destination.width / 2, destination.y + 15, { steps: 12 });
    await page.locator(".inbox-column.drop-active").waitFor();
    await page.mouse.up();
    await page.waitForFunction(() => window.taskManagementQA.moveRequested());
  };
  const dragToFooter = async (fraction = 0.5) => {
    const source = await card.boundingBox();
    const content = await page.locator(".inbox-workbench-content").boundingBox();
    await page.mouse.move(source.x + 35, source.y + 25);
    await page.mouse.down();
    await page.mouse.move(source.x + 55, source.y + 50, { steps: 4 });
    await recycle.waitFor();
    await page.mouse.move(content.x + content.width * fraction, content.y + content.height - 30, {
      steps: 20,
    });
    await page.waitForFunction(() =>
      document.querySelector("[data-board-delete]")?.classList.contains("is-active"),
    );
    const [r, f] = await Promise.all([
      recycle.boundingBox(),
      page.locator(".inbox-sidebar-bottom").boundingBox(),
    ]);
    assert(Math.abs(r.x - content.x) < 1 && Math.abs(r.width - content.width) < 1);
    assert(Math.abs(r.y - f.y) < 1 && Math.abs(r.height - f.height) < 1);
  };
  const more = page.getByRole("button", { name: "更多任务操作", exact: true });
  const openSettings = async () => {
    await more.click();
    await page.getByRole("menuitem", { name: "自动调度设置", exact: true }).click();
    await page.getByRole("dialog", { name: "自动调度设置", exact: true }).waitFor();
  };
  let passed = false;
  try {
    await page.addInitScript(() => {
      const key = "lumo.task-board.preferences.v1";
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ compact: true }));
    });
    await page.goto(address);
    await card.waitFor();
    assert.equal(
      await card.evaluate((element) => getComputedStyle(element.parentElement).gap),
      "7px",
    );
    await page.getByRole("button", { name: "显示设置", exact: true }).click();
    const display = page.getByRole("dialog", { name: "显示设置", exact: true });
    await display.waitFor();
    assert.equal(await display.getByRole("checkbox").count(), 5);
    assert.equal(await display.getByText("紧凑间距", { exact: true }).count(), 0);
    assert.equal(await display.getByText("批量管理", { exact: true }).count(), 0);
    const doneToggle = display.getByRole("checkbox", { name: "已完成", exact: true });
    const doneColumn = page.locator('[data-board-column="done"]');
    await doneToggle.uncheck();
    await doneColumn.waitFor({ state: "detached" });
    await doneToggle.check();
    await doneColumn.waitFor();
    await capture("task-display-settings", { animations: "disabled" });
    await page.keyboard.press("Escape");
    await display.waitFor({ state: "hidden" });

    await more.press("Enter");
    const batchAction = page.getByRole("menuitem", { name: "批量管理", exact: true });
    await batchAction.waitFor();
    await capture("task-more-menu", { animations: "disabled" });
    await batchAction.press("Enter");
    const batchBar = page.locator(".inbox-batch-bar");
    await batchBar.waitFor();
    assert.equal(await more.evaluate((element) => document.activeElement === element), true);
    const cardCheckbox = card.getByRole("checkbox");
    await cardCheckbox.check();
    await batchBar.getByText("已选 1 项", { exact: true }).waitFor();
    await capture("task-batch-management", { animations: "disabled" });
    await batchBar.getByRole("button", { name: "完成", exact: true }).click();
    await batchBar.waitFor({ state: "detached" });
    await more.click();
    await batchAction.click();
    await batchBar.getByText("已选 0 项", { exact: true }).waitFor();
    assert.equal(await cardCheckbox.isChecked(), false);
    await more.click();
    await batchAction.click();
    await batchBar.waitFor({ state: "detached" });
    checks.push(
      "Display settings only toggle columns, legacy spacing uses the default, and More toggles batch selection by keyboard and pointer",
    );
    const clarify = page.locator('[data-board-column="clarify"]');
    const ready = page.locator('[data-board-column="ready"]');
    const pendingCard = page.locator('[data-task-id="clarify-task"]');
    const cardOrder = () =>
      ready.locator("[data-task-id]").evaluateAll((cards) => cards.map((el) => el.dataset.taskId));
    await page.evaluate(() => (window.taskManagementQA.holdNextMove = true));
    await dragTo(pendingCard, card);
    await ready.getByText("正在移动", { exact: true }).waitFor();
    assert.deepEqual(await cardOrder(), ["clarify-task", "delete-task"]);
    assert.equal(await clarify.locator("[data-task-id]").count(), 0);
    assert.equal(
      await pendingCard.evaluate((element) => getComputedStyle(element).transform),
      "none",
    );
    await page.evaluate(async () => {
      window.taskManagementQA.publishTaskSnapshot();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    assert.deepEqual(await cardOrder(), ["clarify-task", "delete-task"]);
    await page.evaluate(() => {
      window.taskManagementQA.failListReads = true;
      window.taskManagementQA.finishMove(true);
    });
    await ready.getByText("正在移动", { exact: true }).waitFor({ state: "detached" });
    await ready.locator('[data-task-id="clarify-task"]').waitFor();
    assert.equal(await clarify.locator("[data-task-id]").count(), 0);
    assert.ok(await page.evaluate(() => window.taskManagementQA.listReadFailures > 0));
    await page.evaluate(async () => {
      window.taskManagementQA.failListReads = false;
      await window.taskManagementQA.refreshTasks();
    });
    assert.deepEqual(await cardOrder(), ["clarify-task", "delete-task"]);
    assert.equal(await clarify.locator("[data-task-id]").count(), 0);
    assert.equal(
      await page.evaluate(
        () => window.taskManagementQA.items().find((item) => item.id === "clarify-task").stage,
      ),
      "ready",
    );
    await page.evaluate(() => (window.taskManagementQA.holdNextMove = true));
    await dragTo(pendingCard, clarify.locator(".inbox-column-items"));
    await clarify.getByText("正在移动", { exact: true }).waitFor();
    await page.evaluate(() => window.taskManagementQA.finishMove(false));
    await page.getByText("此次移动未保存，请重试", { exact: true }).waitFor();
    await ready.locator('[data-task-id="clarify-task"]').waitFor();
    assert.deepEqual(await cardOrder(), ["clarify-task", "delete-task"]);
    assert.equal(await clarify.locator("[data-task-id]").count(), 0);
    checks.push(
      "Cross-column drop survives a stale snapshot and a failed read after a successful write. A rejected write restores the prior position.",
    );
    assert.equal(await recycle.count(), 0);
    for (const fraction of [0.02, 0.5, 0.98]) {
      await dragToFooter(fraction);
      if (fraction === 0.5) await capture("desktop-delete-hover");
      await page.keyboard.press("Escape");
      await page.mouse.up();
      assert.equal(await recycle.count(), 0);
      assert.equal(await card.count(), 1);
    }
    checks.push(
      "Deletion footer spans the task panel, aligns with the sidebar footer, and accepts pointer entry at both edges and the center; Escape preserves the task",
    );
    await dragToFooter();
    await page.mouse.up();
    await card.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog", { name: "永久删除任务" }).count(), 0);
    checks.push("Dropping in the delete area commits the deletion directly without a dialog");
    await page.reload();
    await card.waitFor();
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await dragToFooter();
    await capture("desktop-delete-dark");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.setViewportSize({ width: 1050, height: 740 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      document.documentElement.dataset.motion = "reduce";
    });
    await dragToFooter(0.98);
    assert.equal(
      await recycle.evaluate((element) => getComputedStyle(element).animationName),
      "none",
    );
    await capture("desktop-delete-narrow");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    checks.push(
      "Light and dark themes, 1050 px window and reduced motion keep the footer aligned and interactive",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings();
    const dialog = page.getByRole("dialog", { name: "自动调度设置", exact: true });
    const input = dialog.getByRole("spinbutton", { name: "自定义并发任务数", exact: true });
    assert.equal(await dialog.getByText("最多保留等待进程", { exact: true }).count(), 0);
    const custom = dialog.getByRole("radio", { name: "自定义", exact: true });
    const [cb, ib] = await Promise.all([custom.boundingBox(), input.boundingBox()]);
    assert(Math.abs(cb.y - ib.y) < 3 && ib.x > cb.x + cb.width);
    await input.fill("4");
    const editor = dialog.getByRole("textbox", { name: "执行电脑规则", exact: true });
    await editor.click();
    await page.keyboard.press("End");
    for (const name of ["验收技能", "项目检查规则", "文档工具"]) {
      await page.keyboard.type(" @");
      await page.getByRole("option", { name: new RegExp(name) }).click();
    }
    await capture("desktop-scheduling-rules");
    await dialog.getByRole("button", { name: "保存调度设置", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const settings = await page.evaluate(() => window.taskManagementQA.settings());
    assert.equal(settings.concurrency, 4);
    assert.deepEqual([...settings.mentionIds].sort(), [
      "resource:qa-mcp",
      "resource:qa-rule",
      "resource:qa-skill",
    ]);
    assert(settings.rules.includes("resource:qa-mcp"));
    checks.push(
      "Custom concurrency sits after its radio; the rich rule editor selects Skill, rule and MCP resources and saves their IDs",
    );
    await openSettings();
    await input.fill("0");
    await dialog.getByRole("button", { name: "保存调度设置", exact: true }).click();
    await dialog.getByRole("alert").filter({ hasText: "1–8" }).waitFor();
    assert.equal((await page.evaluate(() => window.taskManagementQA.settings())).concurrency, 4);
    await input.fill("6");
    await page.setViewportSize({ width: 390, height: 844 });
    await capture("desktop-scheduling-narrow");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal((await page.evaluate(() => window.taskManagementQA.settings())).concurrency, 4);
    checks.push(
      "Invalid custom values cannot save; cancel preserves saved settings; 390 px settings remain within the viewport",
    );
    await page.goto(new URL("?scrolling", address).href);
    const readyList = page.locator('[data-board-column="ready"] .inbox-column-items');
    const clarifyList = page.locator('[data-board-column="clarify"] .inbox-column-items');
    const board = page.locator(".inbox-board-scroll");
    let cardHeight;
    for (const height of [900, 700]) {
      await page.setViewportSize({ width: 1440, height });
      await board.evaluate((element) => (element.scrollLeft = 0));
      await readyList.evaluate((element) => (element.scrollTop = 0));
      const sizes = await board.evaluate((element) => {
        const layout = element.closest(".inbox-board-layout");
        const content = layout.parentElement;
        return {
          layoutHeight: layout.clientHeight,
          contentHeight: content.clientHeight,
          viewportHeight: element.clientHeight,
          boardOverflow: element.scrollHeight - element.clientHeight,
          columnHeights: [...element.querySelectorAll("[data-board-column]")].map(
            (column) => column.getBoundingClientRect().height,
          ),
        };
      });
      assert.equal(sizes.layoutHeight, sizes.contentHeight);
      assert.equal(sizes.boardOverflow, 0);
      assert(sizes.columnHeights.every((columnHeight) => columnHeight === sizes.viewportHeight));
      const readyCard = await readyList.locator(".inbox-task-card").nth(1).boundingBox();
      cardHeight ??= readyCard.height;
      assert.equal(readyCard.height, cardHeight);
      const heading = page.locator('[data-board-column="ready"] .inbox-column-heading');
      const headingY = (await heading.boundingBox()).y;
      await page.mouse.move(readyCard.x + 30, readyCard.y + 20);
      await page.mouse.wheel(0, 5000);
      await page.waitForFunction(() => {
        const list = document.querySelector('[data-board-column="ready"] .inbox-column-items');
        return list.scrollTop > 0 && list.scrollHeight - list.clientHeight - list.scrollTop <= 1;
      });
      const lastCard = await readyList.locator(".inbox-task-card").last().boundingBox();
      const listBounds = await readyList.boundingBox();
      assert(lastCard.y + lastCard.height <= listBounds.y + listBounds.height);
      assert.equal((await heading.boundingBox()).y, headingY);
      assert.equal(await clarifyList.evaluate((element) => element.scrollTop), 0);
      assert.equal(await board.evaluate((element) => element.scrollTop), 0);
      if (height === 700) {
        await capture("desktop-queue-scroll");
        const grip = await heading.locator(".inbox-column-handle").boundingBox();
        const scrollTop = await readyList.evaluate((element) => element.scrollTop);
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + 100, grip.y + grip.height / 2, { steps: 8 });
        const preview = page.locator(".inbox-column-drag-preview .inbox-column-items");
        assert.equal(await preview.evaluate((element) => element.scrollTop), scrollTop);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await preview.waitFor({ state: "detached" });
        await page.mouse.move(listBounds.x + 30, listBounds.y + 30);
      }
      await page.mouse.wheel(700, 0);
      await page.waitForFunction(
        () => document.querySelector(".inbox-board-scroll").scrollLeft > 0,
      );
      assert.equal(await board.evaluate((element) => element.scrollTop), 0);
    }
    checks.push(
      "The board fills the content area at both heights. Vertical wheel input stays in the active card list with its heading fixed, and horizontal scrolling reaches other columns.",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(address);
    for (const stage of ["review", "done"]) {
      const target = page.locator(`[data-board-column="${stage}"]`);
      await target.scrollIntoViewIfNeeded();
      await ready.scrollIntoViewIfNeeded();
      // Keep both columns visible at once, including the rightmost Done column.
      await page.setViewportSize({ width: 1840, height: 900 });
      const task = ready.locator('[data-task-id="delete-task"]');
      await task.waitFor();
      const [source, destination] = await Promise.all([task.boundingBox(), target.boundingBox()]);
      await page.mouse.move(source.x + 35, source.y + 25);
      await page.mouse.down();
      await page.mouse.move(destination.x + destination.width / 2, destination.y + 90, {
        steps: 12,
      });
      await target.and(page.locator(".drop-active")).waitFor();
      await page.mouse.up();
      await target.locator('[data-task-id="delete-task"]').waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.taskManagementQA.writes.map((value) => value.action)),
        [stage === "review" ? "mark-review" : "mark-done"],
      );
      await capture(`desktop-ready-to-${stage}`, { animations: "disabled" });
      await page.reload();
    }
    checks.push(
      "Ready cards can be dragged directly into Review and Done without starting execution",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    const reviewCard = page.locator('[data-task-id="review-task"]');
    const completedCard = page.locator('[data-task-id="done-task"]');
    const done = page.locator('[data-board-column="done"]');
    await completedCard.scrollIntoViewIfNeeded();
    const reviewBounds = await reviewCard.boundingBox();
    const doneBounds = await completedCard.boundingBox();
    await page.mouse.move(reviewBounds.x + 35, reviewBounds.y + 25);
    await page.mouse.down();
    await page.mouse.move(doneBounds.x + doneBounds.width / 2, doneBounds.y + 15, { steps: 12 });
    await done.locator(".drop-before").waitFor();
    await page.mouse.up();
    await done
      .locator('[data-task-id="review-task"]')
      .getByText("已完成", { exact: true })
      .waitFor();
    await page.locator(".inbox-task-drag-preview").waitFor({ state: "detached" });
    await done.locator("[data-task-id]").first().and(reviewCard).waitFor();
    assert.deepEqual(
      await done
        .locator("[data-task-id]")
        .evaluateAll((cards) => cards.map((el) => el.dataset.taskId)),
      ["review-task", "done-task"],
    );
    const actions = await page.evaluate(() => window.taskManagementQA.writes);
    assert.deepEqual(
      actions.map(({ action }) => action),
      ["accept"],
    );
    assert.equal(actions[0].runId, "run-review-task");
    assert.equal(actions[0].place, true);
    assert.equal(actions[0].beforeId, "done-task");
    assert.equal(await page.getByRole("button", { name: "关闭任务详情", exact: true }).count(), 0);
    await capture("review-drag-completed");
    checks.push(
      "Dropping a completed execution into Done accepts its current run and saves its position",
    );
    await page.goto(new URL("?start-failure", address).href);
    await page.getByRole("button", { name: "在执行中新建任务", exact: true }).click();
    const creation = page.getByRole("dialog", { name: "新建任务", exact: true });
    await creation.getByRole("textbox", { name: "任务名称" }).fill("保留执行失败的任务");
    await creation.getByRole("textbox", { name: "任务说明" }).fill("先验证执行上限");
    await page.evaluate(() => (window.taskManagementQA.failListReads = true));
    await creation.getByRole("button", { name: "创建任务" }).click();
    await page.getByText("已达到任务并发上限", { exact: true }).waitFor();
    const [start] = await page.evaluate(() => window.taskManagementQA.writes);
    assert.equal(start.draft.automation.roleMode, "direct");
    assert.ok(await page.evaluate(() => window.taskManagementQA.listReadFailures > 0));
    await creation.waitFor({ state: "hidden" });
    const detail = page.getByRole("region", { name: "任务详情" });
    await page.locator(`[data-task-id="${start.id}"]`).waitFor();
    await page.evaluate(() => (window.taskManagementQA.failListReads = false));
    await detail.getByRole("textbox", { name: "任务说明" }).fill("改为稍后执行");
    await detail.getByRole("button", { name: "保存任务" }).click();
    await page.waitForFunction(() =>
      window.taskManagementQA.writes.some((w) => w.action === "edit"),
    );
    const saved = await page.evaluate(() =>
      window.taskManagementQA.items().filter((item) => item.title === "保留执行失败的任务"),
    );
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, start.id);
    assert.equal(saved[0].instruction, "改为稍后执行");
    assert.equal(saved[0].automation.roleMode, "direct");
    checks.push(
      "A failed start and list refresh leave the saved task editable with its inherited role and identity",
    );
    await page.goto(new URL("?manual-review", address).href);
    await reviewCard
      .getByRole("button", { name: "查看任务：移动端任务详情调整", exact: true })
      .click();
    await detail.getByText("另行完成的交付已核对", { exact: true }).waitFor();
    await detail.getByRole("button", { name: "确认完成", exact: true }).click();
    await done.locator('[data-task-id="review-task"]').waitFor();
    const [manual] = await page.evaluate(() => window.taskManagementQA.writes);
    assert.equal(manual.action, "accept");
    assert.equal(manual.runId, "run-existing-session");
    checks.push(
      "A manually marked review shows its evidence and accepts while retaining the old run",
    );
    await page.goto(new URL("?session-recovery", address).href);
    await reviewCard
      .getByRole("button", { name: "查看任务：移动端任务详情调整", exact: true })
      .click();
    await detail.getByText("原执行会话已删除", { exact: true }).waitFor();
    const recover = detail.getByRole("button", { name: "重新创建会话并执行", exact: true });
    assert.ok(await recover.isEnabled());
    await capture("deleted-execution-session");
    await recover.click();
    await page.locator('[data-board-column="running"] [data-task-id="review-task"]').waitFor();
    const [recovery] = await page.evaluate(() => window.taskManagementQA.writes);
    assert.equal(recovery.action, "start");
    assert.equal(recovery.id, "review-task");
    const [replacement] = await page.evaluate(() => window.taskManagementQA.items());
    assert.equal(replacement.sessionId, "replacement-session");
    assert.equal(replacement.executionSessionMissing, false);
    await detail.getByText("原执行会话已删除", { exact: true }).waitFor({ state: "detached" });
    checks.push(
      "A deleted execution chat exposes recovery and starts a replacement on the same task.",
    );
    assert.deepEqual(errors, []);
    passed = true;
  } catch (error) {
    await capture("task-management-failure");
    throw error;
  } finally {
    await writeFile(
      join(output, "desktop-verification.json"),
      JSON.stringify({ passed, syntheticTransport: true, checks, errors }, null, 2),
    );
    console.log(JSON.stringify({ passed, checks, errors }, null, 2));
    await context.close();
    await page.video()?.saveAs(join(output, "desktop-tasks.webm"));
    await browser.close();
    await vite.close();
  }
}
