import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createMobileTaskModelFixture } from "./verify-mobile-task-models.mjs";

export function createMobileTaskStateFixture({ useHub, useTaskInbox }) {
  const fixture = createMobileTaskModelFixture({ useHub, useTaskInbox });
  const base = structuredClone(fixture.items[1]);
  const task = (id, title, patch = {}) => ({
    ...structuredClone(base),
    id,
    title,
    sessionId: `session-${id}`,
    runId: `run-${id}`,
    ...patch,
  });
  fixture.items.push(
    task("clarify", "补充发布渠道", { stage: "clarify", clarificationRequired: true }),
    task("waiting", "整理需求验收记录", {
      state: "started",
      stage: "running",
      executionStatus: "running",
      executionWaiting: "permission",
      management: { attempt: 1, rulesSnapshot: "", waitingSuspended: true },
    }),
    task("review", "移动端任务详情调整", {
      state: "started",
      stage: "review",
      executionStatus: "completed",
      executionLinked: true,
    }),
    task("rework", "核对状态筛选与计数", {
      state: "started",
      stage: "review",
      executionStatus: "completed",
      executionLinked: true,
    }),
    task("done", "修复项目列表筛选", {
      state: "started",
      stage: "done",
      executionStatus: "completed",
    }),
    task("failed", "检查部署结果", {
      state: "started",
      stage: "ready",
      executionStatus: "error",
    }),
    task("stopped", "继续核对目录权限", {
      state: "started",
      stage: "ready",
      executionStatus: "cancelled",
    }),
    task("archived", "保留上周验收记录", {
      management: { archivedAt: Date.now(), attempt: 1, rulesSnapshot: "" },
      automation: {
        enabled: false,
        roleMode: "direct",
        dependencies: [],
        rules: "",
        maxAttempts: 3,
      },
    }),
    task("legacy-archive", "旧版已清理记录", { state: "dismissed" }),
    ...Array.from({ length: 31 }, (_, index) =>
      task(`page-${index}`, `项目检查 ${index + 1}`, {
        note: index === 30 ? "PAGINATED_QA_SEARCH" : "",
      }),
    ),
  );
  fixture.actions = [];
  const publish = () =>
    useTaskInbox.setState({
      page: {
        items: structuredClone(fixture.items),
        total: fixture.items.length,
        counts: {
          pending: fixture.items.filter((item) => item.state === "pending").length,
          started: fixture.items.filter((item) => item.state === "started").length,
          dismissed: fixture.items.filter((item) => item.state === "dismissed").length,
        },
      },
      error: "",
    });
  const native = fixture.native;
  fixture.native = async (command, args = {}) => {
    if (command === "task_inbox_list" && args.limit === 30 && args.offset === 0) {
      await fixture.beforeMobileList?.();
    }
    if (
      command === "task_inbox_action" ||
      (command === "task_inbox_update" && args.action === "restore")
    ) {
      const request = args.request || args;
      const item = fixture.items.find((item) => item.id === request.id);
      assert(item);
      if (item.revision !== request.revision) throw Error("任务已更新，请刷新后再操作");
      fixture.actions.push(structuredClone(request));
      if (request.action === "accept") {
        assert.equal(item.stage, "review");
        item.stage = "done";
      }
      if (request.action === "rework") {
        assert(request.note.trim());
        item.stage = "running";
        item.executionStatus = "running";
      }
      if (request.action === "stop") {
        item.stage = "ready";
        item.executionStatus = "cancelled";
        item.executionWaiting = undefined;
      }
      if (request.action === "archive" || request.action === "unarchive") {
        item.management = {
          ...item.management,
          archivedAt: request.action === "archive" ? Date.now() : undefined,
        };
      }
      if (request.action === "restore") item.state = "pending";
      item.revision++;
      publish();
      return { handled: true, value: structuredClone(item) };
    }
    return native(command, args);
  };
  publish();
  return fixture;
}

export async function verifyMobileTaskStates({ page, fixture, useTaskInbox, output }) {
  const checks = [],
    errors = [];
  const evidence = { passed: false, fixtureOnly: true, encryptedRelay: true, checks, errors };
  const capture = (name) => page.screenshot({ path: join(output, name + ".png") });
  const tab = (name) => page.getByRole("tab", { name: new RegExp(`^${name} \\d+$`) });
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const row = (id) => page.getByTestId(`task-item-${id}`);
  const refresh = async () => {
    await page.getByRole("button", { name: "刷新", exact: true }).last().click();
    await page.waitForFunction(
      () => !document.querySelector('[aria-label="刷新"][aria-disabled="true"]'),
    );
  };
  try {
    await page.getByRole("tab", { name: "任务", exact: true }).click();
    await page.getByRole("tab", { name: "全部 40", exact: true }).waitFor();
    assert.equal(await tab("全部").getAttribute("aria-selected"), "true");
    assert.equal(await tab("全部").getAttribute("aria-label"), "全部 40");
    assert.equal(await tab("已归档").getAttribute("aria-label"), "已归档 2");
    assert.equal(await row("archived").count(), 0);
    await row("waiting").getByTestId("task-indicator-approval").waitFor();
    await row("review").getByTestId("task-indicator-review").waitFor();
    await row("done").getByTestId("task-indicator-completed").waitFor();
    await row("failed").getByTestId("task-indicator-error").waitFor();
    assert.equal(await row("stopped").getByTestId("task-indicator-error").count(), 0);
    await capture("mobile-all-statuses");
    const devices = page.getByRole("tab", { name: "设备", exact: true });
    const tasks = page.getByRole("tab", { name: "任务", exact: true });
    const list = page.getByTestId("mobile-task-list");
    await list.evaluate((element) => {
      element.scrollTop = 420;
    });
    await devices.click();
    await tasks.click();
    assert.equal(await list.evaluate((element) => element.scrollTop), 420);
    checks.push(
      "Complete paginated task records produce seven real status filters, accurate counts and separate archived records. Returning to Tasks preserves the list scroll position",
    );
    await page
      .getByRole("textbox", { name: "搜索任务", exact: true })
      .fill(" paginated_qa_search ");
    await row("page-30").waitFor();
    assert.equal(await page.getByTestId(/^task-item-/).count(), 1);
    const taskSearch = page.getByRole("textbox", { name: "搜索任务", exact: true });
    await taskSearch.blur();
    await devices.click();
    assert.equal(await taskSearch.count(), 0);
    const readStarted = Promise.withResolvers();
    const releaseRead = Promise.withResolvers();
    let refreshRequests = 0;
    fixture.beforeMobileList = () => {
      refreshRequests++;
      readStarted.resolve();
      return releaseRead.promise;
    };
    const cachedTask = fixture.items.find((item) => item.id === "page-30");
    const originalTitle = cachedTask.title;
    const syncedTitle = "已静默同步的项目检查";
    try {
      cachedTask.title = syncedTitle;
      await tasks.click();
      await row("page-30").getByText(originalTitle, { exact: true }).waitFor();
      assert.equal(await taskSearch.inputValue(), " paginated_qa_search ");
      await Promise.race([
        readStarted.promise,
        page.waitForTimeout(5000).then(() => {
          assert(refreshRequests, "returning to Tasks should start a background read");
        }),
      ]);
      assert.equal(await page.getByTestId("mobile-task-list-loading").count(), 0);
      await devices.click();
      await tasks.click();
      await row("page-30").getByText(originalTitle, { exact: true }).waitFor();
      releaseRead.resolve();
      await row("page-30").getByText(syncedTitle, { exact: true }).waitFor();
      assert.equal(refreshRequests, 1);
    } finally {
      releaseRead.resolve();
      fixture.beforeMobileList = undefined;
      cachedTask.title = originalTitle;
    }
    checks.push(
      "Returning to Tasks preserves the filtered list during a delayed refresh, updates it in place and reuses an in-flight read",
    );
    await page.getByRole("textbox", { name: "搜索任务", exact: true }).fill("不存在的任务");
    await page.getByText("没有匹配的任务", { exact: true }).waitFor();
    await click("清除搜索");
    checks.push(
      "Search includes tasks beyond the first page, supplementary notes, trimmed input and an actionable empty state",
    );
    await tab("待澄清").click();
    await row("clarify").waitFor();
    await row("clarify").getByRole("button", { name: "补充后执行", exact: true }).waitFor();
    await tab("执行中").click();
    await row("waiting").getByRole("button", { name: "处理授权", exact: true }).waitFor();
    await capture("mobile-running-permission");
    const openRunningActions = () =>
      row("waiting").getByRole("button", { name: "更多", exact: true }).click();
    await openRunningActions();
    const sheet = page.getByRole("dialog", { name: "整理需求验收记录", exact: true });
    await sheet.waitFor();
    const panel = page.getByTestId("mobile-action-sheet");
    const viewAction = sheet.getByRole("button", { name: "查看执行会话", exact: true });
    const stopAction = sheet.getByRole("button", { name: "停止执行", exact: true });
    const cancelAction = sheet.getByRole("button", { name: "取消", exact: true });
    const bounds = await panel.boundingBox();
    const rows = await Promise.all(
      [viewAction, stopAction, cancelAction].map((row) => row.boundingBox()),
    );
    assert(bounds && rows.every((row) => row && row.height === 44 && row.width === bounds.width));
    const [heading, actionLabel, cancelLabel] = await Promise.all([
      sheet.getByRole("heading", { name: "整理需求验收记录", exact: true }).boundingBox(),
      viewAction.getByText("查看执行会话", { exact: true }).boundingBox(),
      cancelAction.getByText("取消", { exact: true }).boundingBox(),
    ]);
    assert(heading && actionLabel && cancelLabel);
    assert(Math.abs(heading.x - actionLabel.x) < 1 && Math.abs(heading.x - cancelLabel.x) < 1);
    assert.equal(
      await stopAction.evaluate((node) => getComputedStyle(node).borderTopStyle),
      "solid",
    );
    assert(rows[2].y - rows[1].y - rows[1].height >= 6);
    await capture("mobile-task-action-sheet");
    await cancelAction.tap();
    await sheet.waitFor({ state: "hidden" });
    await openRunningActions();
    await sheet.waitFor();
    await page.getByTestId("mobile-action-sheet-backdrop").tap({ position: { x: 20, y: 20 } });
    await sheet.waitFor({ state: "hidden" });
    await openRunningActions();
    await sheet.waitFor();
    await page.goBack();
    await sheet.waitFor({ state: "hidden" });
    assert.equal(fixture.actions.length, 0);
    await openRunningActions();
    checks.push(
      "Task action sheet offers full-width rows, an independent cancel row and dismissal by cancel, backdrop or browser back",
    );
    assert.equal(await page.getByRole("button", { name: "允许自动执行", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "暂停自动执行", exact: true }).count(), 0);
    await click("停止执行");
    await click("取消");
    assert.equal(fixture.items.find((item) => item.id === "waiting").stage, "running");
    await row("waiting").getByRole("button", { name: "更多", exact: true }).click();
    await click("停止执行");
    await click("确认停止");
    await page.getByText("暂无执行中任务", { exact: true }).waitFor();
    assert.equal(fixture.actions.filter((action) => action.action === "stop").length, 1);
    checks.push(
      "Clarification opens editing; waiting execution offers authorization; task actions omit individual scheduler switches; stop submits once after confirmation",
    );
    await tab("待审核").click();
    await row("review").getByTestId("task-indicator-review").tap();
    await click("返回列表");
    await row("review").getByTestId("task-indicator-review").waitFor();
    await capture("mobile-review-status");
    await row("review").getByRole("button", { name: "验收完成", exact: true }).click();
    await row("review").waitFor({ state: "detached" });
    assert.equal(fixture.items.find((item) => item.id === "review").stage, "done");
    await row("rework").getByRole("button", { name: "更多", exact: true }).click();
    await click("提出修改");
    assert(await page.getByRole("button", { name: "提交并继续执行", exact: true }).isDisabled());
    await page
      .getByRole("textbox", { name: "修改要求", exact: true })
      .fill("补充窄屏和离线状态的验收结果");
    await capture("mobile-review-rework");
    await click("提交并继续执行");
    await page.getByText("暂无待审核任务", { exact: true }).waitFor();
    assert.equal(
      fixture.actions.find((action) => action.action === "rework").note,
      "补充窄屏和离线状态的验收结果",
    );
    checks.push(
      "Review acceptance moves the real record to completed; rework requires a note and returns it to running",
    );
    await tab("已完成").click();
    await row("review").getByTestId("task-indicator-completed").waitFor();
    await capture("mobile-completed-status");
    await row("done").getByTestId("task-indicator-completed").tap();
    await click("返回列表");
    assert.equal(await row("done").getByTestId("task-indicator-completed").count(), 0);
    await row("review").getByTestId("task-indicator-completed").waitFor();
    await row("review").getByRole("button", { name: "更多", exact: true }).click();
    await click("归档任务");
    await click("确认归档");
    await row("review").waitFor({ state: "detached" });
    await tab("已归档").click();
    await row("review").waitFor();
    await capture("mobile-archived-tasks");
    await row("archived").getByRole("button", { name: "恢复任务", exact: true }).click();
    await row("archived").waitFor({ state: "detached" });
    assert.equal(
      fixture.items.find((item) => item.id === "archived").management.archivedAt,
      undefined,
    );
    await row("legacy-archive").getByRole("button", { name: "恢复任务", exact: true }).click();
    await row("legacy-archive").waitFor({ state: "detached" });
    checks.push("Archive and restore preserve records and support legacy cleaned tasks");
    await tab("执行中").click();
    await row("rework").getByTestId("task-indicator-running").waitFor();
    await row("rework").getByRole("button", { name: "更多", exact: true }).click();
    await click("停止执行");
    fixture.items.find((item) => item.id === "rework").revision++;
    await click("确认停止");
    await page.getByRole("alert").filter({ hasText: "任务已更新" }).last().waitFor();
    assert.equal(fixture.items.find((item) => item.id === "rework").stage, "running");
    await click("取消");
    await refresh();
    checks.push(
      "A stale task revision is rejected and leaves execution intact; refresh recovers the current record",
    );
    await tab("待执行").click();
    await row("stopped").getByRole("button", { name: "继续执行", exact: true }).waitFor();
    await row("failed").getByTestId("task-indicator-error").tap();
    await click("返回列表");
    await refresh();
    assert.equal(await row("failed").getByTestId("task-indicator-error").count(), 0);
    checks.push(
      "任务执行显示加载动画，待审核和待授权显示黄点，打开任务后清除本次红绿点，刷新后保持",
    );
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 852 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 320) await capture("mobile-statuses-320");
    }
    checks.push(
      "Stopped execution can continue and the status list fits 320, 390 and 768 px viewports",
    );
    evidence.passed = true;
  } catch (error) {
    errors.push(String(error));
    await capture("mobile-task-states-failure");
    throw error;
  } finally {
    await writeFile(join(output, "mobile-verification.json"), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence, null, 2));
  }
}
