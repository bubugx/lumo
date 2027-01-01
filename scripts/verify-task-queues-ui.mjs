import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

// Production components served by verify-task-management-ui.mjs --serve.
// This covers UI only; --automation --queues-only covers the real native scheduler.
const output = resolve(process.env.LUMO_TASK_QUEUES_QA_OUTPUT || "work/qa/task-queues");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  recordVideo: { dir: output, size: { width: 1440, height: 940 } },
});
const page = await context.newPage(),
  checks = [],
  errors = [];
page.setDefaultTimeout(12000);
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error" && !message.location().url.endsWith("/favicon.ico"))
    errors.push(message.text());
});
const capture = (name) =>
  page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
const open = async (name) => {
  await page.getByRole("button", { name: "更多任务操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  return page.getByRole("dialog", { name, exact: true });
};
let passed = false;
try {
  await page.goto(process.env.LUMO_TASK_QUEUES_QA_URL || "http://127.0.0.1:1503/");
  await page.locator('[data-task-id="delete-task"]').waitFor();
  const dialog = await open("创建任务队列");
  assert.equal(await dialog.getByRole("combobox").count(), 0);
  await dialog.getByRole("textbox", { name: "队列名称 1", exact: true }).fill("版本发布");
  const add = dialog.getByRole("button", { name: "添加任务队列", exact: true });
  const [rowBounds, addBounds] = await Promise.all([
    dialog.locator(".inbox-workflow-row").boundingBox(),
    add.boundingBox(),
  ]);
  assert(Math.abs(rowBounds.width - addBounds.width) < 1);
  assert.equal(await add.evaluate((node) => getComputedStyle(node).borderTopStyle), "dashed");
  assert.equal((await add.textContent()).trim(), "");
  await add.click();
  assert.equal((await page.evaluate(() => window.taskManagementQA.settings())).columns.length, 0);
  await dialog.getByRole("textbox", { name: "队列名称 2", exact: true }).fill("内容制作");
  assert.equal(await dialog.getByRole("switch").count(), 0);
  await capture("queues-create-light");
  await dialog.getByRole("button", { name: "保存任务队列", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const [release, content] = (await page.evaluate(() => window.taskManagementQA.settings()))
    .columns;
  assert.equal(release.name, "版本发布");
  assert.equal(content.name, "内容制作");
  assert.equal("automatic" in release, false);
  assert.equal("automatic" in content, false);
  assert.equal("stage" in release, false);
  checks.push(
    "Queue form saves group names without stage or automatic settings; icon-only dashed add spans the row and never submits",
  );

  await page
    .getByRole("navigation", { name: "任务视图" })
    .getByRole("button", { name: /全部任务/ })
    .click();
  const original = await page.evaluate(() => window.taskManagementQA.items());
  for (const item of original) {
    await page.getByRole("button", { name: `管理任务：${item.title}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "移入版本发布", exact: true }).click();
    await page
      .locator(`[data-task-id="${item.id}"] .inbox-task-queue`)
      .getByText("版本发布", { exact: true })
      .waitFor();
  }
  const assigned = await page.evaluate(() => window.taskManagementQA.items());
  assert.deepEqual(
    assigned.map((item) => item.stage),
    original.map((item) => item.stage),
  );
  assert(assigned.every((item) => item.automation.columnId === release.id));
  await page.getByRole("button", { name: "查看队列：版本发布", exact: true }).click();
  assert.equal(await page.locator("[data-board-column]").count(), 5);
  assert.equal(await page.locator("[data-task-id]").count(), 5);
  const readyBadge = page.locator('[data-task-id="delete-task"] .inbox-task-automation-badge');
  assert.equal(await readyBadge.count(), 0);
  await page.getByRole("button", { name: "开启自动调度", exact: true }).click();
  await readyBadge.waitFor();
  assert.equal(await readyBadge.textContent(), "全局调度");
  assert.equal(
    await page.locator('[data-task-id="clarify-task"] .inbox-task-automation-badge').count(),
    0,
  );
  await page.getByRole("button", { name: "暂停自动调度", exact: true }).click();
  await readyBadge.waitFor({ state: "detached" });
  await capture("queues-board-light");
  const create = page.getByRole("dialog", { name: "新建任务", exact: true });
  const createReadyTask = async (title, group) => {
    await page.locator(".inbox-sidebar-new").click();
    await create.getByRole("textbox", { name: "任务名称", exact: true }).fill(title);
    await create.getByRole("textbox", { name: "任务说明", exact: true }).fill("核对任务分组");
    assert.equal(await create.getByRole("combobox", { name: /队列/ }).count(), 0);
    const submit = create.getByRole("button", { name: "创建任务", exact: true });
    await create.locator("button:not(:disabled)").and(submit).waitFor();
    if (group) {
      await create.getByText(`将归入「${group}」`, { exact: true }).waitFor();
      await capture("queues-create-in-group");
    } else {
      assert.equal(await create.getByText(/将归入|默认队列/).count(), 0);
    }
    await submit.click();
    await create.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    return page.evaluate(
      (name) => window.taskManagementQA.items().find((item) => item.title === name),
      title,
    );
  };
  const grouped = await createReadyTask("从队列新建的任务", "版本发布");
  assert.equal(grouped.automation?.columnId, release.id);
  await page
    .getByRole("navigation", { name: "任务视图" })
    .getByRole("button", { name: /全部任务/ })
    .click();
  const ungrouped = await createReadyTask("从全部任务新建", "");
  assert.equal(ungrouped.automation?.columnId, undefined);
  await page.getByRole("button", { name: "查看队列：版本发布", exact: true }).click();
  checks.push(
    "Grouping preserves the five stages and global scheduling remains independent; creating from a queue inherits it and creating from All Tasks needs no group",
  );

  const detail = page.getByRole("region", { name: "任务详情", exact: true });
  const more = detail.getByRole("button", { name: "任务更多操作", exact: true });
  const configuration = page.getByRole("dialog", { name: "任务配置", exact: true });
  const roleSelect = configuration.getByRole("combobox", { name: "角色选择方式" });
  const openConfiguration = async (keyboard = false) => {
    assert.equal(await detail.getByRole("combobox", { name: "角色选择方式" }).count(), 0);
    const action = page.getByRole("menuitem", { name: "任务配置", exact: true });
    if (keyboard) {
      await more.press("Enter");
      await action.press("Enter");
    } else {
      await more.click();
      await action.click();
    }
    await roleSelect.waitFor();
    assert.equal(
      await configuration.getByRole("combobox", { name: "任务队列", exact: true }).count(),
      0,
    );
  };
  const detailQueueAction = async (name, screenshot) => {
    await more.click();
    const action = page.getByRole("menuitem", { name, exact: true });
    if (screenshot) {
      await action.waitFor();
      await capture(screenshot);
    }
    await action.click();
  };

  await page.getByRole("button", { name: "查看任务：核对任务状态与操作", exact: true }).click();
  const instruction = detail.getByRole("textbox", { name: "任务说明", exact: true });
  const draft = "仅核对选中的任务，保留这段尚未保存的说明";
  await instruction.fill(draft);
  await detail.locator(".inbox-execution-settings > summary").click();
  await openConfiguration(true);
  const initialRole = await roleSelect.innerText();
  await roleSelect.click();
  await page.getByRole("option", { name: "使用所选执行器", exact: true }).click();
  await page.locator('.select-content[role="listbox"]').waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.locator(".task-inbox-configuration-modal").waitFor({ state: "detached" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "任务更多操作",
  );
  assert.equal(await instruction.inputValue(), draft);
  await openConfiguration();
  assert.equal(await roleSelect.innerText(), initialRole);
  await roleSelect.click();
  await page.getByRole("option", { name: "使用所选执行器", exact: true }).click();
  await configuration.getByRole("button", { name: "应用", exact: true }).click();
  await configuration.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "管理任务：补充发布渠道", exact: true }).click();
  await page.getByRole("menuitem", { name: "移入内容制作", exact: true }).click();
  await page.locator('[data-task-id="clarify-task"]').waitFor({ state: "hidden" });
  const afterOtherTitle = await detail.getByRole("textbox", { name: "任务名称" }).inputValue();
  const afterOtherMove = await instruction.inputValue();
  await detailQueueAction("移入内容制作", "queues-detail-menu");
  await page.locator('[data-task-id="delete-task"]').waitFor({ state: "hidden" });
  assert.match(await detail.locator(".inbox-detail-topline").innerText(), /内容制作/);
  assert.deepEqual(
    [afterOtherTitle, afterOtherMove, await instruction.inputValue()],
    ["核对任务状态与操作", draft, draft],
  );
  await detail.getByRole("button", { name: "保存任务", exact: true }).click();
  await page.waitForFunction(() =>
    window.taskManagementQA.writes.some((write) => write.action === "edit"),
  );
  const saved = await page.evaluate(() => window.taskManagementQA.items());
  const active = saved.find((item) => item.id === "delete-task");
  assert.equal(active.title, "核对任务状态与操作");
  assert.equal(active.instruction, draft);
  assert.equal(active.automation.columnId, content.id);
  assert.equal(active.automation.roleMode, "direct");
  assert.equal(
    saved.find((item) => item.id === "clarify-task").instruction,
    original.find((item) => item.id === "clarify-task").instruction,
  );
  await detail.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  const saveToast = page.locator(".lumo-message").filter({ hasText: "任务已保存。" });
  if (await saveToast.isVisible()) await saveToast.locator(".lumo-message-close").click();
  checks.push("Moving another card and the open task preserves its unsaved text and role on save");

  await page.getByRole("button", { name: "查看任务：移动端任务详情调整", exact: true }).click();
  await detail.getByRole("button", { name: "任务", exact: true }).click();
  await openConfiguration(true);
  await capture("task-configuration");
  await configuration.getByRole("button", { name: "取消", exact: true }).click();
  await configuration.waitFor({ state: "hidden" });
  await detailQueueAction("移出队列");
  await page.locator('[data-task-id="review-task"]').waitFor({ state: "hidden" });
  const moved = (await page.evaluate(() => window.taskManagementQA.items())).find(
    (item) => item.id === "review-task",
  );
  assert.equal(moved.stage, "review");
  assert.equal(moved.automation.columnId, undefined);
  assert.doesNotMatch(
    await detail.locator(".inbox-detail-topline").innerText(),
    /版本发布|默认队列/,
  );
  await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  checks.push(
    "The keyboard-accessible configuration dialog isolates unsaved changes, and removing a group from the task menu preserves its stage",
  );

  for (const scenario of [
    { theme: "dark", width: 1440, height: 940, name: "queues-manage-dark" },
    { theme: "light", width: 1050, height: 700, name: "queues-manage-narrow" },
  ]) {
    await page.setViewportSize({ width: scenario.width, height: scenario.height });
    await page.evaluate(({ theme }) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.motion = "reduce";
    }, scenario);
    await page.getByRole("button", { name: "查看任务：整理需求验收记录", exact: true }).click();
    await detail.getByRole("button", { name: "任务", exact: true }).click();
    await openConfiguration();
    assert(await configuration.evaluate((panel) => panel.scrollWidth <= panel.clientWidth));
    await capture(`task-settings-${scenario.theme}-${scenario.width}`);
    await configuration.getByRole("button", { name: "取消", exact: true }).click();
    await configuration.waitFor({ state: "hidden" });
    await detail.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    const manage = await open("管理任务队列");
    await capture(scenario.name);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await manage.getByRole("button", { name: "取消", exact: true }).click();
  }
  checks.push(
    "Light and dark themes, narrow window and reduced motion keep queue controls within the viewport",
  );

  await page.getByRole("button", { name: "接入与测试", exact: true }).click();
  const sources = page.getByRole("dialog", { name: "接入与测试", exact: true });
  await sources.getByRole("tab", { name: "外部 MCP / HTTP", exact: true }).click();
  for (const name of ["测试接口", "调用示例与参数"]) {
    const summary = sources.locator(".inbox-settings-panel > summary").filter({ hasText: name });
    await summary.waitFor();
  }
  const examples = sources.getByText("调用示例与参数", { exact: true });
  await examples.click();
  await sources.getByText("lumo_propose_task", { exact: true }).waitFor();
  checks.push(
    "The existing integration panels still show interface testing and example parameters",
  );
  assert.deepEqual(errors, []);
  passed = true;
} catch (error) {
  await capture("queues-failure");
  throw error;
} finally {
  await writeFile(
    join(output, "verification.json"),
    JSON.stringify({ passed, syntheticTransport: true, checks, errors }, null, 2),
  );
  await context.close();
  await page.video()?.saveAs(join(output, "business-queues-ui.webm"));
  await page.video()?.delete();
  await browser.close();
  console.log(JSON.stringify({ passed, checks, errors }, null, 2));
}
