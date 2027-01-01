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
  page.setDefaultNavigationTimeout(45000);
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
  const verifyTeamFilter = async () => {
    await page.goto(new URL("?team-filter", address).href);
    const sidebar = page.getByRole("complementary", { name: "任务管理导航", exact: true });
    const header = page.locator(".inbox-workbench-header");
    const disclosure = sidebar.getByRole("button", { name: "团队任务", exact: true });
    const teamOptions = sidebar.getByRole("group", { name: "团队筛选" });
    const team = (name, pressed) => teamOptions.getByRole("button", { name, exact: true, pressed });
    const clearTeam = header.getByRole("button", { name: "清除团队筛选", exact: true });
    const board = page.locator(".inbox-board");
    const cards = board.locator("[data-task-id]");
    const detail = page.getByRole("region", { name: "任务详情", exact: true });
    const assertCards = (ids) =>
      page.waitForFunction(
        (expected) =>
          JSON.stringify(
            [...document.querySelectorAll(".inbox-board [data-task-id]")]
              .map((element) => element.dataset.taskId)
              .sort(),
          ) === JSON.stringify(expected),
        ids.sort(),
      );
    await card.waitFor();
    assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
    assert.equal(await teamOptions.isVisible(), false);
    const initialCount = await cards.count();
    await disclosure.press("Enter");
    await team("发布团队", false).waitFor();
    assert.equal(await teamOptions.getByRole("button").count(), 3);
    assert.equal(await cards.count(), initialCount);
    assert.equal(await clearTeam.count(), 0);
    await team("发布团队", false).press("Space");
    await assertCards(["shared:team-review", "shared:team-offer", "shared:team-unassigned"]);
    assert.equal(await disclosure.getAttribute("aria-expanded"), "true");
    assert.equal(
      await team("发布团队", true).evaluate((element) => document.activeElement === element),
      true,
    );
    assert.equal(await page.locator(".inbox-workbench-content.has-detail").count(), 0);
    await team("发布团队", true).blur();
    await page.mouse.move(0, 0);
    await capture("team-task-sidebar-filter", { animations: "disabled" });
    await team("支持团队", false).click();
    await assertCards(["shared:support-task"]);
    await board.getByRole("button", { name: "查看任务：排查支持请求", exact: true }).click();
    await detail.getByRole("heading", { name: "排查支持请求", exact: true }).waitFor();
    await detail.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    await detail.waitFor({ state: "hidden" });
    await disclosure.click();
    await teamOptions.waitFor({ state: "hidden" });
    await assertCards(["shared:support-task"]);

    await sidebar.getByRole("button", { name: "收起任务导航", exact: true }).click();
    await header.getByRole("button", { name: "团队任务", exact: true }).click();
    await team("支持团队", true).waitFor();
    await team("设计团队", false).click();
    await team("设计团队", true).waitFor();
    await board.waitFor();
    await assertCards([]);
    await clearTeam.click();
    await card.waitFor();
    await team("设计团队", false).waitFor();

    await page.goto(new URL("?team-roles", address).href);
    await team("发布团队", true).waitFor();
    await assertCards(["shared:team-review", "shared:team-offer", "shared:team-unassigned"]);
    await page.goto(address);
    await card.waitFor();
    assert.equal(await disclosure.count(), 0);
    checks.push(
      "Team choices open in the sidebar, keep keyboard focus on selection, and filter the existing board across accessible teams, including teams with no tasks.",
      "Collapsing the team list preserves the selection. The compact toolbar reopens the sidebar, the header clears the scope, and a direct team link marks the selected team.",
    );
  };
  const verifyRoles = async () => {
    await page.goto(new URL("?roles", address).href);
    const header = page.locator(".inbox-workbench-header");
    const sidebar = page.getByRole("complementary", { name: "任务管理导航", exact: true });
    const roleDisclosure = sidebar.getByRole("button", { name: "按角色筛选", exact: true });
    const roleNavigation = sidebar.getByRole("navigation", { name: "角色筛选", exact: true });
    const viewNavigation = sidebar.getByRole("navigation", { name: "任务视图", exact: true });
    const role = (name, pressed) => roleNavigation.getByRole("button", { name, pressed });
    const qaRole = /^测试工程师/;
    const allRoles = /^全部角色/;
    const acceptRole = /^验收工程师/;
    const releaseRole = /^发布工程师/;
    const board = page.locator(".inbox-board");
    const columns = board.locator("[data-board-column]");
    const taskCard = (id) => board.locator(`[data-task-id="${id}"]`);
    const taskButton = (title) =>
      board.getByRole("button", { name: `查看任务：${title}`, exact: true });
    const taskCount = async (count) => {
      await page.waitForFunction(
        (expected) => document.querySelectorAll(".inbox-board [data-task-id]").length === expected,
        count,
      );
      assert.equal(await columns.count(), 5);
    };
    const roleAction = async (name) => {
      await sidebar.getByRole("button", { name: "角色操作", exact: true }).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const filters = header.getByRole("button", { name: "任务筛选", exact: true });
    const sourcePicker = page.getByRole("combobox", { name: "筛选来源", exact: true });
    const pick = async (picker, name) => {
      await picker.click();
      await page.getByRole("option", { name, exact: typeof name === "string" }).click();
    };
    const displayButton = header.getByRole("button", { name: "显示设置", exact: true });
    const display = page.getByRole("dialog", { name: "显示设置", exact: true });
    const verifyHeader = async () => {
      const rowCount = await header.evaluate((element) => {
        const boxes = [...element.children]
          .map((control) => control.getBoundingClientRect())
          .filter(({ width, height }) => width > 0 && height > 0);
        const center = (rect) => rect.top + rect.height / 2;
        return boxes.length === 0
          ? 0
          : Math.max(...boxes.map(center)) - Math.min(...boxes.map(center));
      });
      assert(rowCount <= 4, "task toolbar controls must stay aligned on one line");
    };
    await roleDisclosure.waitFor();
    assert.equal(await roleDisclosure.getAttribute("aria-expanded"), "false");
    assert.equal(await roleNavigation.isVisible(), false);
    assert.equal(
      await sidebar.getByRole("group", { name: "任务显示方式", exact: true }).count(),
      0,
    );
    await taskCount(5);
    await verifyHeader();
    await roleDisclosure.press("Enter");
    await role(allRoles, true).waitFor();
    assert.equal(await role(acceptRole).count(), 0);
    assert.equal(await roleNavigation.getByRole("searchbox").count(), 0);
    assert.equal(await roleNavigation.getByRole("textbox").count(), 0);
    const allTasks = viewNavigation.getByRole("button", { name: /^全部任务/ });
    for (const entry of [role(allRoles), role(qaRole), role(releaseRole)]) {
      for (const part of [
        ":scope > svg, :scope > span[aria-hidden]",
        ":scope > span:not([aria-hidden])",
      ]) {
        const [expected, actual] = await Promise.all([
          allTasks.locator(part).boundingBox(),
          entry.locator(part).boundingBox(),
        ]);
        assert(expected && actual && Math.abs(expected.x - actual.x) < 1);
      }
    }
    await role(qaRole).click();
    await taskCount(2);
    await board.locator('[data-board-column="ready"] [data-task-id="delete-task"]').waitFor();
    await board.locator('[data-board-column="review"] [data-task-id="review-task"]').waitFor();
    await role(qaRole, true).waitFor();
    await roleDisclosure.click();
    await roleNavigation.waitFor({ state: "hidden" });
    await taskCount(2);
    await roleDisclosure.click();
    await role(releaseRole).click();
    await taskCount(1);
    await board.locator('[data-board-column="running"] [data-task-id="running-task"]').waitFor();
    await role(allRoles).click();
    await taskCount(5);

    await page.evaluate(() => window.taskManagementQA.openRoleTasks("qa-role"));
    await role(qaRole, true).waitFor();
    await taskCount(2);
    await viewNavigation.getByRole("button", { name: /^待审核/ }).click();
    await taskCount(1);
    await taskCard("review-task").waitFor();
    await viewNavigation.getByRole("button", { name: /^全部任务/ }).click();
    await sidebar.getByRole("button", { name: "查看队列：发布验收", exact: true }).click();
    await taskCount(1);
    await taskCard("delete-task").waitFor();
    await filters.click();
    await pick(sourcePicker, "定时检查");
    await taskCount(0);
    await role(qaRole, true).waitFor();
    await role(releaseRole).waitFor();
    await pick(sourcePicker, "手动添加");
    await taskCount(1);
    await pick(sourcePicker, "全部来源");
    await filters.click();
    await viewNavigation.getByRole("button", { name: /^全部任务/ }).click();
    await taskCount(2);
    await page.mouse.move(0, 0);
    await capture("role-filtered-board", { animations: "disabled" });

    const work = page.getByRole("dialog", { name: "角色会话记录", exact: true });
    await roleAction("角色会话记录");
    const history = work.locator("details").filter({ hasText: "2 次点名" });
    const historySource = work.getByRole("combobox", { name: "筛选来源", exact: true });
    await pick(historySource, "角色协作");
    await work.getByText("当前范围暂无会话记录", { exact: true }).waitFor();
    await pick(historySource, "聊天点名");
    await history.locator("summary").getByText("发布方案 · 对齐记录", { exact: true }).waitFor();
    await history.locator("summary").click();
    await history.getByRole("button", { name: /确认历史验收项/ }).click();
    await page.waitForFunction(
      () => window.taskManagementQA.roleFocus().messageId === "earlier-review-result",
    );
    await work.waitFor({ state: "hidden" });
    await roleAction("角色会话记录");
    const pendingChat = work.getByRole("button", { name: /复核发布清单/ });
    await pendingChat.getByText("等待执行", { exact: true }).waitFor();
    await pendingChat.click();
    await page.waitForFunction(() => window.taskManagementQA.activeSession() === "other-session");
    await page.waitForFunction(() => {
      const focus = window.taskManagementQA.roleFocus();
      return focus.messageId === "next-role-message" && focus.target === "queue";
    });
    await work.waitFor({ state: "hidden" });
    await roleAction("新建角色会话");
    await page.waitForFunction(() => window.taskManagementQA.activeRole() === "qa-role");
    const fixedChat = await page.evaluate(() => window.taskManagementQA.activeSession());
    await roleAction("新建角色会话");
    await page.waitForFunction(
      (first) =>
        window.taskManagementQA.activeSession() !== first &&
        window.taskManagementQA.activeRole() === "qa-role",
      fixedChat,
    );
    const latestChat = await page.evaluate(() => window.taskManagementQA.activeSession());
    await roleAction("角色会话记录");
    await pendingChat.click();
    await page.waitForFunction(() => window.taskManagementQA.activeSession() === "other-session");
    await work.waitFor({ state: "hidden" });
    await roleAction("继续最近会话");
    await page.waitForFunction(
      (latest) => window.taskManagementQA.activeSession() === latest,
      latestChat,
    );
    await taskButton("核对任务状态与操作").click();
    const detail = page.getByRole("region", { name: "任务详情" });
    await detail.waitFor();
    await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    await roleAction("给此角色派活");
    const creation = page.getByRole("dialog", { name: "给角色派活" });
    await creation.getByText("测试工程师", { exact: true }).waitFor();
    await creation.getByRole("textbox", { name: "任务名称" }).fill("待派发角色事项");
    await creation.getByRole("textbox", { name: "任务说明" }).fill("先存为待办");
    await creation.getByRole("button", { name: "存为待办", exact: true }).click();
    await detail.waitFor();
    const held = await page.evaluate(() =>
      window.taskManagementQA.items().find((entry) => entry.title === "待派发角色事项"),
    );
    assert.equal(held.manualDispatch, true);
    assert.equal(held.automation.roleId, "qa-role");
    assert.equal(held.runId, undefined);
    await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    await taskCard(held.id).waitFor();
    await page.evaluate(() =>
      window.taskManagementQA.openRoleTaskDraft({
        roleId: "qa-role",
        workspaceId: "project",
        sourceSessionId: "existing-session",
      }),
    );
    await creation.getByText("Lumo", { exact: true }).waitFor();
    assert.equal(await creation.getByRole("region", { name: "执行现场", exact: true }).count(), 0);
    await creation.getByRole("textbox", { name: "任务名称" }).fill("从聊天派活");
    await creation.getByRole("textbox", { name: "任务说明" }).fill("生成新执行");
    await creation.getByRole("button", { name: "确认派发", exact: true }).click();
    await page.waitForFunction(() =>
      window.taskManagementQA.writes.some((entry) => entry.action === "start"),
    );
    const states = await page.evaluate(() => window.taskManagementQA.writes);
    assert.equal(states[1].sessionId, "existing-session");
    assert.equal(states[1].linked, false);
    assert.equal(states[1].proposal.draft.workspaceId, "project");
    assert.equal(states[1].proposal.draft.automation.roleId, "qa-role");
    assert.equal(states[2].id, states[1].proposal.idempotencyKey);
    await detail.getByRole("button", { name: "执行会话", exact: true }).click();
    assert.equal(await detail.getByRole("region", { name: "执行现场", exact: true }).count(), 0);
    assert.equal(await detail.getByRole("region", { name: "执行操作", exact: true }).count(), 0);
    await detail.getByRole("button", { name: "任务", exact: true }).click();
    const liveActions = detail.getByRole("region", { name: "执行操作" });
    await liveActions.waitFor();
    await detail
      .locator(".inbox-editor-footer")
      .getByRole("region", { name: "执行操作" })
      .waitFor();
    assert.equal(await liveActions.locator("p").count(), 0);
    assert.equal(await liveActions.getByRole("button", { name: "改派角色" }).isDisabled(), true);
    assert.equal(await detail.getByRole("region", { name: "执行现场", exact: true }).count(), 0);
    await liveActions.getByRole("button", { name: "停止执行", exact: true }).click();
    const stop = page.getByRole("dialog", { name: "停止执行", exact: true });
    assert.equal(await stop.getByRole("region", { name: "执行现场", exact: true }).count(), 0);
    await stop.getByRole("button", { name: "确认停止", exact: true }).click();
    await stop.waitFor({ state: "hidden" });
    await liveActions.getByRole("button", { name: "停止执行", exact: true }).waitFor({
      state: "hidden",
    });
    assert.equal(
      await liveActions.getByRole("button", { name: "继续原执行", exact: true }).isEnabled(),
      true,
    );
    await page.waitForFunction(() =>
      window.taskManagementQA.writes.some(
        ({ action, runId }) => action === "stop" && runId === "queued-role-turn",
      ),
    );
    await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    await taskButton("移动端任务详情调整").click();
    await detail.getByRole("button", { name: "任务", exact: true }).click();
    await liveActions.getByRole("button", { name: "继续原执行", exact: true }).click();
    const continuation = page.getByRole("dialog", { name: "继续原执行", exact: true });
    await continuation.getByRole("textbox", { name: "本轮要求" }).waitFor();
    assert.equal(
      await continuation.getByRole("region", { name: "执行现场", exact: true }).count(),
      0,
    );
    await continuation.getByRole("button", { name: "取消", exact: true }).click();
    await liveActions.getByRole("button", { name: "改派角色", exact: true }).click();
    const reassignment = page.getByRole("dialog", { name: "改派角色", exact: true });
    await reassignment.getByRole("combobox", { name: "接手角色" }).waitFor();
    assert.equal(
      await reassignment.getByRole("region", { name: "执行现场", exact: true }).count(),
      0,
    );
    await reassignment.getByRole("button", { name: "取消", exact: true }).click();
    await liveActions.getByRole("button", { name: "另起任务", exact: true }).click();
    const separate = page.getByRole("dialog", { name: "新建独立任务", exact: true });
    await separate.getByRole("textbox", { name: "任务名称" }).waitFor();
    assert.match(
      await separate.getByRole("textbox", { name: "任务名称" }).inputValue(),
      /后续任务/,
    );
    assert.equal(await separate.getByText("原会话私有补充", { exact: true }).count(), 0);
    await separate.getByRole("button", { name: "取消", exact: true }).click();
    await taskButton("移动端任务详情调整").click();
    await detail.getByRole("button", { name: "任务", exact: true }).click();
    const more = detail.getByRole("button", { name: "任务更多操作", exact: true });
    const configuration = page.getByRole("dialog", { name: "任务配置", exact: true });
    const openConfiguration = async () => {
      await more.click();
      await page.getByRole("menuitem", { name: "任务配置", exact: true }).click();
    };
    await openConfiguration();
    await configuration.getByRole("combobox", { name: "角色选择方式" }).click();
    await page.getByRole("option", { name: "使用所选执行器", exact: true }).click();
    await configuration.getByRole("button", { name: "保存角色分配", exact: true }).click();
    await configuration.waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      window.taskManagementQA.writes.some(
        ({ action, id }) => action === "policy" && id === "review-task",
      ),
    );
    await openConfiguration();
    await configuration
      .getByRole("combobox", { name: "角色选择方式" })
      .getByText("使用所选执行器")
      .waitFor();
    await configuration.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
    await capture("role-assignment");
    await page.reload();
    await roleDisclosure.waitFor();
    assert.equal(await roleDisclosure.getAttribute("aria-expanded"), "false");
    assert.equal(await roleNavigation.isVisible(), false);
    await taskCount(2);
    await roleDisclosure.click();
    await role(qaRole, true).waitFor();
    await sidebar.getByRole("button", { name: "收起任务导航", exact: true }).press("Enter");
    await sidebar.waitFor({ state: "hidden" });
    const rolePicker = page.getByRole("combobox", { name: "筛选角色", exact: true });
    for (const width of [540, 480, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
      });
      await taskCount(2);
      await verifyHeader();
      await displayButton.press("Enter");
      await display.waitFor();
      assert.equal(await display.getByRole("checkbox").count(), 5);
      const bounds = await display.boundingBox();
      assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      await page.keyboard.press("Escape");
      await display.waitFor({ state: "hidden" });
      assert(await displayButton.evaluate((button) => button === document.activeElement));
      if (width === 540) {
        await filters.press("Enter");
        await rolePicker.getByText("测试工程师", { exact: true }).waitFor();
        await rolePicker.click();
        assert.equal(await page.getByRole("option", { name: acceptRole }).count(), 0);
        await page.getByRole("option", { name: releaseRole }).click();
        await taskCount(1);
        await pick(rolePicker, allRoles);
        await taskCount(5);
        await pick(rolePicker, qaRole);
        await taskCount(2);
        await filters.click();
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        true,
      );
      await capture(`roles-${width}-dark`);
    }
    await page.goto(new URL("?role-queue-focus", address).href);
    const tray = page.getByRole("button", { name: /待执行任务/, expanded: true });
    await tray.press("Enter");
    await page.getByRole("button", { name: /待执行任务/, expanded: false }).waitFor();
    await page.evaluate(() => window.taskManagementQA.focusQueuedRole("next-role-message"));
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("data-queued-message-id") === "next-role-message",
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("?team-roles", address).href);
    await header.getByRole("button", { name: "清除团队筛选", exact: true }).waitFor();
    await header.getByRole("button", { name: "展开任务导航", exact: true }).click();
    assert.equal(await roleDisclosure.getAttribute("aria-expanded"), "false");
    await taskCount(3);
    await taskCard("shared:team-offer").getByText("待接收", { exact: true }).waitFor();
    await taskCard("shared:team-unassigned").getByText("未分派", { exact: true }).waitFor();
    await roleDisclosure.click();
    await role(allRoles, true).waitFor();
    assert.equal(await role(acceptRole).count(), 0);
    assert.equal(await role(releaseRole).count(), 0);
    await role(qaRole).click();
    await taskCount(1);
    await board
      .locator('[data-board-column="review"] [data-task-id="shared:team-review"]')
      .waitFor();
    await capture("team-role-filtered-board", { animations: "disabled" });
    await role(allRoles).click();
    await taskCount(3);
    await taskCard("shared:team-offer").waitFor();
    await taskCard("shared:team-unassigned").waitFor();

    await page.goto(new URL("?unassigned-roles", address).href);
    await taskCount(5);
    if ((await roleDisclosure.getAttribute("aria-expanded")) === "true")
      await roleDisclosure.click();
    const roleSection = sidebar.locator(".inbox-role-filter");
    const sectionHeight = () => roleSection.evaluate((element) => element.offsetHeight);
    const closedHeight = await sectionHeight();
    await roleDisclosure.click();
    assert.equal(await roleDisclosure.getAttribute("aria-expanded"), "true");
    assert.equal(await roleNavigation.isVisible(), false);
    assert.equal(await sectionHeight(), closedHeight);
    await sidebar.getByRole("button", { name: "收起任务导航", exact: true }).click();
    await filters.click();
    assert.equal(await rolePicker.count(), 0);
    checks.push(
      "Only used roles appear, aligned with task navigation without a search field. If no task uses a role, expanding the sidebar filter adds no content and the compact filter has no role option.",
      "The collapsed sidebar role filter narrows the existing five-column board and composes with view, source and queue scope. All roles clears the filter and includes unassigned tasks.",
      "An explicit team scope uses the same columns and local execution role for the team's bound task. Offers awaiting acceptance and unassigned team tasks reappear when the role filter clears.",
      "Saving holds the task; dispatch starts it once and keeps the originating chat unlinked.",
      "A queued chat assignment appears before the first assistant reply, and message navigation opens the collapsed queue and focuses the exact item.",
      "The role's conversation records fold completed mentions by source conversation and locate the selected reply. The role menu can create independent conversations bound to the same role.",
      "Continue, reassign and create independent task are distinct actions, and a queued run cannot be reassigned.",
      "Task details and action dialogs omit workspace diagnostics, and stopping the correct run re-enables continuation.",
      "Execution controls stay in the task details footer and role policy saves from the configuration dialog.",
      "The toolbar remains on one line at 540px, 480px and 390px. With the sidebar collapsed, the role moves into task filters and Display retains all five column toggles.",
    );
  };
  const verifyAdmission = async () => {
    await page.goto(new URL("?admission", address).href);
    await card.getByRole("button", { name: "查看任务：核对任务状态与操作", exact: true }).click();
    const detail = page.getByRole("region", { name: "任务详情" });
    const start = detail.getByRole("button", { name: "开始执行", exact: true });
    const title = "释放槽位后重试同一任务";
    await detail.getByRole("textbox", { name: "任务名称" }).fill(title);
    await start.click();
    await page.getByText("执行槽位已满，等待当前任务结束后继续", { exact: true }).waitFor();
    const snapshot = () =>
      page.evaluate(() => {
        const qa = window.taskManagementQA;
        return { items: qa.items(), sessions: qa.sessionIds(), writes: qa.writes };
      });
    const refused = await snapshot();
    assert.equal(refused.items.length, 1);
    const [saved] = refused.items;
    assert.equal(saved.title, title);
    assert.equal(saved.id, "delete-task");
    assert.equal(saved.stage, "ready");
    assert.equal(saved.state, "pending");
    assert.ok(!saved.sessionId && !saved.runId);
    assert.deepEqual(refused.sessions, []);
    assert.deepEqual(
      refused.writes.map((write) => write.action),
      ["edit", "start"],
    );
    assert.equal(refused.writes[1].revision, saved.revision);
    await page.evaluate(() => (window.taskManagementQA.slotsFull = false));
    await start.click();
    await page.locator('[data-board-column="running"] [data-task-id="delete-task"]').waitFor();
    const retried = await snapshot();
    assert.deepEqual(
      retried.writes.map((write) => write.action),
      ["edit", "start", "start"],
    );
    assert.equal(retried.writes[2].revision, saved.revision);
    assert.equal(retried.items.length, 1);
    assert.equal(retried.items[0].id, saved.id);
    assert.equal(retried.items[0].title, title);
    assert.ok(retried.items[0].runId);
    assert.deepEqual(retried.sessions, [retried.items[0].sessionId]);
    checks.push(
      "Full execution slots preserve edits without creating a chat. Retrying starts the same task without another edit.",
    );
  };
  let passed = false;
  async function verify() {
    if (process.argv.includes("--team-filter")) return verifyTeamFilter();
    if (process.argv.includes("--roles")) {
      await verifyRoles();
      return;
    }
    if (process.argv.includes("--admission-only")) return verifyAdmission();
    await verifyTeamFilter();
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
    await verifyAdmission();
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
    for (const stopped of [false, true]) {
      await page.goto(new URL("?session-recovery" + (stopped ? "&stopped" : ""), address).href);
      await page
        .locator('[data-task-id="review-task"]')
        .getByRole("button", { name: "查看任务：移动端任务详情调整", exact: true })
        .click();
      await detail.getByText("原执行会话已删除", { exact: true }).waitFor();
      const recover = detail.getByRole("button", { name: "重新创建会话并执行", exact: true });
      assert.ok(await recover.isEnabled());
      await capture(stopped ? "deleted-stopped-session" : "deleted-execution-session");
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
        stopped
          ? "A stopped task with a deleted chat can be executed again on the same task."
          : "A deleted execution chat exposes recovery and starts a replacement on the same task.",
      );
    }
  }
  try {
    await verify();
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
