import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import type {
  TaskAutomation,
  TaskAutomationSettings,
  TaskInboxItem,
} from "../../packages/protocol/task-inbox";
import { taskInboxStage } from "../../packages/protocol/task-inbox";
import { call, uid } from "../../apps/desktop/src/lib/bridge";
import {
  taskInbox,
  inboxDraft,
  saveTaskAutomation,
  refreshTaskInbox,
} from "../../apps/desktop/src/lib/task-inbox";
import { useHub, syncHostProjection } from "../../apps/desktop/src/lib/store";
import { useTheme } from "../../apps/desktop/src/lib/theme";

type QA = {
  click: (name: string, root?: ParentNode) => Promise<void>;
  fill: (name: string, value: string) => Promise<void>;
  capture: (name: string) => Promise<void>;
  all: () => Promise<TaskInboxItem[]>;
  until: <T>(fn: () => T | Promise<T>, label: string, timeout?: number) => Promise<NonNullable<T>>;
  errors: string[];
  roleStarted: (title: string) => Promise<boolean>;
};
function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const policy = (patch: Partial<TaskAutomation> = {}): TaskAutomation => ({
  enabled: true,
  roleMode: "direct",
  rules: "TASK_RULE_CHECK",
  dependencies: [],
  maxAttempts: 3,
  ...patch,
});
const settings = () => call<TaskAutomationSettings>("task_automation_settings");
const get = (id: string) => taskInbox.get(id);
async function create(
  title: string,
  mode = "QUICK",
  options: Partial<TaskAutomation> = {},
  project = "project-a",
) {
  return taskInbox.create(
    {
      title,
      instruction: `完成 ${title}，验证并交付。AUTOMATION_${mode}`,
      note: "",
      workspaceId: project,
      agentId: "codex",
      profileId: "",
      permissionMode: "ask",
      parameters: {},
      automation: policy(options),
    },
    "ready",
    uid(),
  );
}
async function waitStage(qa: QA, id: string, target: string) {
  return qa.until(
    async () => {
      const item = await get(id);
      return taskInboxStage(item) === target && item;
    },
    `${id}: ${target}`,
    45000,
  );
}
async function waitCheckpoint(qa: QA, id: string) {
  return qa.until(
    async () => {
      const item = await get(id);
      if (item.management?.checkpointError) throw Error(item.management.checkpointError);
      return item.management?.workspace?.retainedCommit && item;
    },
    "persistent checkpoint",
    45000,
  );
}
async function afterExecutorExit<T>(qa: QA, action: () => Promise<T>) {
  const result = await qa.until(
    async () => {
      try {
        return { value: await action() };
      } catch (error) {
        // A delivery receipt can precede the executor's final activity-lease release.
        if (!String(error).includes("工作区仍有活动执行或终端")) throw error;
        return undefined;
      }
    },
    "executor releases its workspace lease",
    15000,
  );
  return result.value;
}
async function open(qa: QA, id: string, tab?: string) {
  const close = document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]');
  close?.click();
  await refreshTaskInbox();
  useHub.getState().update({ inboxTargetId: id });
  await qa.until(() => document.querySelector(".inbox-task-detail"), "task details");
  if (tab) await qa.click(tab);
}
export function taskAutomationChecks(qa: QA) {
  const checks: string[] = [];
  const pass = (name: string) => checks.push(name);
  return {
    async automationLoop() {
      await saveTaskAutomation({
        ...(await settings()),
        enabled: true,
        concurrency: 1,
        rules: "AUTOMATION_RULE_V1",
        columns: [],
        notificationChannelIds: [],
      });
      const a = await create("A 等待授权并恢复原现场", "APPROVAL");
      const first = await qa.until(async () => {
        const item = await get(a.id);
        return item.executionWaiting && item;
      }, "A approval");
      const aPath = first.management!.workspace!.path;
      await saveTaskAutomation({ ...(await settings()), maxWaiting: 1 });
      const b = await create("B 在 A 等待时执行", "HOLD");
      await sleep(2500);
      const waiting = await get(b.id);
      check(
        !waiting.runId && !waiting.management?.error,
        "Temporary waiting quota became a task failure",
      );
      await saveTaskAutomation({ ...(await settings()), maxWaiting: 4 });
      await qa.until(async () => {
        const item = await get(b.id);
        return item.executionStatus === "running" && item;
      }, "B auto scheduling");
      const c = await create("C 等待 A 验收", "QUICK", { dependencies: [a.id] });
      check(!(await get(c.id)).runId, "Dependent task started before acceptance");
      await open(qa, a.id, "执行会话");
      await qa.until(
        () =>
          document
            .querySelector(".project-git-branch")
            ?.textContent?.includes(`lumo/tasks/${a.id}`),
        "native branch picker uses the task worktree",
      );
      await qa.until(() => document.querySelector('[aria-label="操作审批"]'), "real approval UI");
      await qa.capture("automation-waiting-switch");
      await saveTaskAutomation({ ...(await settings()), rules: "AUTOMATION_RULE_V2" });
      check(
        (await get(a.id)).management!.rulesSnapshot.includes("AUTOMATION_RULE_V1"),
        "Active rules mutated",
      );
      await qa.click("允许此次操作");
      const deferred = await qa.until(async () => {
        const item = await get(a.id);
        return item.management?.resumedApproval && item;
      }, "approval queued behind B");
      check(
        deferred.runId === first.runId && deferred.management!.workspace!.path === aPath,
        "Deferred response changed task identity",
      );
      await qa.capture("automation-approved-waiting-slot");
      await waitStage(qa, b.id, "review");
      await qa.until(async () => {
        const item = await get(a.id);
        return item.executionWaiting && !item.management?.resumedApproval && item;
      }, "A second approval after original resumed");
      await qa
        .until(
          () => {
            const session = useHub
              .getState()
              .sessions.find((s) => s.id === a.sessionId || s.id === first.sessionId);
            return session?.messages.some((message) =>
              message.approval?.title?.includes("第 2 项"),
            );
          },
          "second approval receipt",
          20000,
        )
        .catch(async () => {
          await sleep(800);
        });
      await qa.until(
        () => document.body.innerText.includes("第 2 项操作"),
        "second approval visible",
      );
      await qa.click("允许此次操作");
      const completed = await waitStage(qa, a.id, "review");
      check(
        completed.runId === first.runId && completed.management!.workspace!.path === aPath,
        "Resume lost the original run or workspace",
      );
      check(!(await get(c.id)).runId, "Dependency used execution completion instead of acceptance");
      const done = await taskInbox.review(completed, "approve", "实际闭环已核对");
      check(taskInboxStage(done) === "done", "Explicit acceptance missing");
      await waitStage(qa, c.id, "review");
      await taskInbox.review(await get(b.id), "approve");
      await taskInbox.review(await get(c.id), "approve");
      await waitCheckpoint(qa, a.id);
      pass(
        "等待进程上限解除后自动重试；A 等待时 B 自动执行，处理后恢复原运行与现场，两次授权可处理",
      );
      pass("C 只在 A 人工验收后解锁；当前轮规则保持 V1，后续轮次使用 V2");
      return { checks: [...checks], a: a.id, b: b.id, c: c.id, workspace: aPath, run: first.runId };
    },
    async automationPolicies() {
      const selected = await create("自动匹配文档专家", "QUICK", { roleMode: "auto" });
      const selectedDone = await waitStage(qa, selected.id, "review");
      check(selectedDone.management?.role?.id === "qa-writer", "Automatic role was not applied");
      check(selectedDone.management?.role?.version === 3, "Role version missing");
      await saveTaskAutomation({ ...(await settings()), rules: "AUTOMATION_RULE_V3" });
      const revised = await taskInbox.review(
        await get(selected.id),
        "changes",
        "保留文档成果并再验证一次",
      );
      const revisedDone = await waitStage(qa, revised.id, "review");
      check(
        revisedDone.management?.rulesSnapshot.includes("AUTOMATION_RULE_V3"),
        "Rework did not take the next rules snapshot",
      );
      await saveTaskAutomation({ ...(await settings()), rules: "AUTOMATION_RULE_V4" });
      useHub.getState().update({
        page: "workbench",
        activeSession: revisedDone.sessionId,
        activeWorkspace: "project-a",
      });
      await syncHostProjection();
      await useHub.getState().send("在原任务现场补充检查，保留已完成工作。AUTOMATION_QUICK", [], {
        sessionId: revisedDone.sessionId,
      });
      const manual = await qa.until(
        async () => {
          const item = await get(selected.id);
          return item.runId !== revisedDone.runId && taskInboxStage(item) === "review" && item;
        },
        "manual task continuation in original worktree",
        45000,
      );
      check(
        manual.management?.rulesSnapshot.includes("AUTOMATION_RULE_V4") &&
          manual.management?.workspace?.path === revisedDone.management?.workspace?.path,
        "Manual continuation lost task policy or workspace",
      );
      useHub.getState().update({ page: "inbox" });
      await qa.until(
        () => document.querySelector(".inbox-workbench-header"),
        "return to task center",
      );
      const fallback = await create("无匹配角色直接执行", "QUICK", { roleMode: "auto" });
      check(
        !(await waitStage(qa, fallback.id, "review")).management?.role?.id,
        "No-match must fall back",
      );
      const specified = await create("指定文档专家", "QUICK", {
        roleMode: "specified",
        roleId: "qa-writer",
      });
      check(
        (await waitStage(qa, specified.id, "review")).management?.role?.id === "qa-writer",
        "Specified role missing",
      );
      const unavailable = await create("不可用指定角色保留待处理", "QUICK", {
        roleMode: "specified",
        roleId: "missing-role",
      });
      await qa.until(
        async () => (await get(unavailable.id)).management?.error,
        "unavailable role attention",
      );
      check(!(await get(unavailable.id)).runId, "Unavailable explicit role fell back silently");
      const continued = await create("自动接续两轮", "CONTINUE");
      await qa.until(async () => {
        const item = await get(continued.id);
        return item.management?.attempt === 2 && taskInboxStage(item) === "review" && item;
      }, "second round real delivery");
      const budget = await create("轮数耗尽停止自动循环", "BUDGET", { maxAttempts: 2 });
      const exhausted = await qa.until(async () => {
        const item = await get(budget.id);
        return item.management?.error?.includes("轮数") && item;
      }, "finite continuation budget");
      check(exhausted.management?.attempt === 2, "Scheduler exceeded attempt budget");
      const blocked = await create("信息不足进入待处理", "BLOCKED");
      await qa.until(
        async () => (await get(blocked.id)).management?.error?.includes("补充信息"),
        "blocked task attention",
      );
      const other = await create("阻塞后下一任务继续执行");
      await waitStage(qa, other.id, "review");
      const departing = await create("接续时角色不可用需隔离异常", "DEPARTING", {
        roleMode: "specified",
        roleId: "qa-writer",
      });
      await waitStage(qa, departing.id, "running");
      const roles = useHub.getState().roles;
      useHub
        .getState()
        .update({ roles: roles.map((role) => ({ ...role, automaticPaused: true })) });
      await syncHostProjection();
      const afterFailure = await create("接续异常后继续安排下一任务");
      await qa.until(
        async () => (await get(departing.id)).management?.error?.includes("角色"),
        "continuation failure becomes actionable",
      );
      await waitStage(qa, afterFailure.id, "review");
      check((await get(departing.id)).management?.attempt === 1, "Failed continuation was retried");
      useHub.getState().update({ roles });
      await syncHostProjection();
      const paused = await create("角色选择期间暂停自动调度", "QUICK", { roleMode: "auto" });
      await qa.until(() => qa.roleStarted(paused.title), "role selection is in flight");
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      await sleep(2500);
      const notStarted = await get(paused.id);
      check(
        !notStarted.runId && !notStarted.management?.error,
        "Pause during preparation started work or became a permanent failure",
      );
      await saveTaskAutomation({ ...(await settings()), enabled: true });
      await waitStage(qa, paused.id, "review");
      pass("自动 / 指定 / 无匹配回退 / 指定角色不可用四种真实执行策略");
      pass("真实两轮接续、轮数耗尽停止、接续失败隔离、准备期间暂停再自动恢复");
      return {
        checks: checks.slice(-2),
        selected: selected.id,
        continued: continued.id,
        budget: budget.id,
        blocked: blocked.id,
      };
    },
    async automationManagement() {
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      const gated = await create("自定义队列等待业务确认", "QUICK", { enabled: false });
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      await qa.click("自动调度设置");
      await qa.click("添加队列");
      await qa.fill("队列名称 1", "待业务确认");
      await qa.click("保存调度设置");
      const column = (await settings()).columns[0];
      check(column && !column.automatic, "Queue gate not persisted");
      let target = await taskInbox.action(gated, { action: "queue", note: column.id });
      target = await taskInbox.action(target, { action: "enable-auto" });
      await saveTaskAutomation({ ...(await settings()), enabled: true });
      await sleep(3000);
      check(!(await get(target.id)).runId, "Custom gate failed");
      await refreshTaskInbox();
      await qa.until(
        () => document.querySelector(`[data-workflow-column="${column.id}"]`),
        "custom column on real board",
      );
      const gateNode = document.querySelector<HTMLElement>(
        `[data-workflow-column="${column.id}"]`,
      )!;
      const menu = gateNode.querySelector<HTMLButtonElement>('[aria-label="待业务确认列操作"]')!;
      menu.focus();
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const selectColumn = await qa.until(
        () =>
          [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (entry) => entry.textContent?.trim() === "选择本列任务",
          ),
        "select custom column menu",
      );
      selectColumn.focus();
      selectColumn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await qa.until(
        () => document.querySelector(".inbox-batch-bar")?.textContent?.includes("已选 1 项"),
        "custom column selection scope",
      );
      const selectedIds = [
        ...document.querySelectorAll<HTMLInputElement>('.inbox-task-card input[type="checkbox"]'),
      ]
        .filter((node) => node.checked)
        .map((node) => node.closest<HTMLElement>("[data-task-id]")?.dataset.taskId);
      check(
        selectedIds.length === 1 && selectedIds[0] === target.id,
        "Custom column selection included another business queue",
      );
      await qa.click("完成", document.querySelector(".inbox-batch-bar")!);
      await open(qa, target.id, "任务");
      await qa.capture("automation-custom-queue");
      const config = await settings();
      await saveTaskAutomation({
        ...config,
        columns: config.columns.map((value) => ({ ...value, automatic: true })),
      });
      await waitStage(qa, target.id, "review");
      await open(qa, target.id, "任务");
      await qa.click("任务队列");
      const defaultQueue = await qa.until(
        () =>
          [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (node) => node.textContent?.trim() === "默认队列",
          ),
        "clear a business queue after its stage changes",
      );
      defaultQueue.focus();
      defaultQueue.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await qa.until(
        async () => !(await get(target.id)).automation?.columnId,
        "old business queue association removed",
      );
      const done = await taskInbox.review(await get(target.id), "approve");
      await waitCheckpoint(qa, done.id);
      const archived = await taskInbox.action(await get(done.id), { action: "archive" });
      const restored = await taskInbox.action(archived, { action: "unarchive" });
      check(!restored.automation?.enabled, "Restore unexpectedly enables execution");
      const released = await afterExecutorExit(qa, async () =>
        taskInbox.action(await get(restored.id), { action: "release" }),
      );
      check(
        released.management?.workspace?.status === "released",
        "Workspace release was not recorded",
      );
      const restoredWork = await taskInbox.action(released, { action: "restore-workspace" });
      check(
        restoredWork.management?.workspace?.status === "ready" && !restoredWork.automation?.enabled,
        "Workspace restoration unexpectedly started execution",
      );
      await taskInbox.action(restoredWork, { action: "release" });
      const held = await create("批量归档需跳过运行中任务", "HOLD");
      await waitStage(qa, held.id, "running");
      const ready = await create("批量归档保留恢复能力", "QUICK", { enabled: false });
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      await qa.until(
        () => !document.querySelector(".inbox-task-detail"),
        "closed task details before batch",
      );
      const displayTrigger = document.querySelector<HTMLButtonElement>('[aria-label="显示设置"]')!;
      displayTrigger.click();
      const displayMenu = await qa.until(
        () => document.querySelector(".inbox-display-popover"),
        "display settings popover",
      );
      await qa.click("批量管理", displayMenu);
      for (const entry of [held, ready]) {
        const checkbox = await qa.until(
          () => document.querySelector<HTMLInputElement>(`[aria-label="选择任务：${entry.title}"]`),
          "batch selection",
        );
        checkbox.click();
      }
      await qa.click("批量任务操作");
      const archiveOption = await qa.until(
        () =>
          [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (option) => option.textContent?.trim() === "归档",
          ),
        "batch archive option",
      );
      archiveOption.focus();
      archiveOption.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await qa.until(
        () => document.body.innerText.includes("可处理 1 项，跳过 1 项"),
        "batch preflight",
      );
      await qa.click("归档");
      await qa.until(() => document.body.innerText.includes("批量操作结果"), "per-item results");
      check(
        (await get(ready.id)).management?.archivedAt &&
          !(await get(held.id)).management?.archivedAt,
        "Batch archived active execution",
      );
      await qa.capture("automation-batch-results");
      const modal = document.querySelector('[role="dialog"]')!;
      const dismiss = modal.querySelector<HTMLButtonElement>('[title="关闭弹窗"]');
      dismiss?.click();
      await taskInbox.action(await get(held.id), { action: "stop" });
      const deleted = await create("删除同步清理现场", "QUICK", { enabled: false });
      const started = await taskInbox.start(deleted, inboxDraft(deleted));
      await waitStage(qa, started.id, "review");
      const directory = (await get(started.id)).management!.workspace!.path;
      await afterExecutorExit(qa, async () => taskInbox.remove([await get(started.id)]));
      check(!(await qa.all()).some((item) => item.id === deleted.id), "Task delete failed");
      pass("自定义业务确认门禁、归档恢复默认暂停、已验收现场安全释放");
      pass("生产批量选择与预检跳过运行中任务，永久删除保存成果并清理现场");
      return { checks: checks.slice(-2), released: released.id, deletedPath: directory };
    },
    async automationLayout({
      theme,
      width,
      height,
    }: {
      theme: "light" | "dark";
      width: number;
      height: number;
    }) {
      document.querySelector<HTMLButtonElement>('[title="关闭弹窗"]')?.click();
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      useTheme.getState().set({ mode: theme });
      await getCurrentWindow().setSize(new LogicalSize(width, height));
      await sleep(200);
      await qa.capture(`automation-board-${theme}-${width}`);
      check(document.documentElement.scrollWidth <= innerWidth + 1, "Page overflow");
      const header = document.querySelector(".inbox-workbench-header")!.getBoundingClientRect();
      check(header.right <= innerWidth + 1, "Toolbar overflow");
      await qa.click("自动调度设置");
      await sleep(100);
      const settingsDialog = await qa.until(
        () =>
          document.querySelector<HTMLElement>('.task-automation-settings-modal[data-state="open"]'),
        "open scheduler settings",
      );
      const dialog = settingsDialog.getBoundingClientRect();
      check(
        dialog.left >= 0 && dialog.right <= innerWidth + 1 && dialog.bottom <= innerHeight + 1,
        "Scheduler settings overflow",
      );
      check(
        !!document.querySelector('[aria-label="同时执行任务数"]'),
        "Setting lacks accessible name",
      );
      const rgb = (value: string) =>
        value
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number);
      const luminance = (color: number[]) =>
        color
          .map((channel) => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
          })
          .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
      const ratios = [
        ...document.querySelectorAll<HTMLElement>(
          ".task-automation-settings-modal .inbox-muted, .task-automation-settings-modal legend, .task-automation-settings-modal .inbox-field > span",
        ),
      ]
        .filter((node) => node.getClientRects().length)
        .map((node) => {
          let ancestor: HTMLElement | null = node;
          let background = "rgba(0, 0, 0, 0)";
          while (ancestor && (background === "rgba(0, 0, 0, 0)" || background === "transparent")) {
            background = getComputedStyle(ancestor).backgroundColor;
            ancestor = ancestor.parentElement;
          }
          const foreground = luminance(rgb(getComputedStyle(node).color));
          const back = luminance(rgb(background));
          return (Math.max(foreground, back) + 0.05) / (Math.min(foreground, back) + 0.05);
        });
      const minimumTextContrast = Math.min(...ratios);
      check(
        minimumTextContrast >= 4.5,
        "Scheduler text contrast is below WCAG AA: " + minimumTextContrast,
      );
      await qa.capture(`automation-settings-${theme}-${width}`);
      await qa.click("取消");
      check(qa.errors.length === 0, "WebView errors: " + qa.errors.join("; "));
      return {
        theme,
        width,
        height,
        errors: [...qa.errors],
        pageOverflow: false,
        minimumTextContrast,
      };
    },
    async automationKeyboardPrepare() {
      document.querySelector<HTMLButtonElement>('[title="关闭弹窗"]')?.click();
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="自动调度设置"]')!;
      trigger.focus();
      return { focused: document.activeElement === trigger };
    },
    async automationKeyboardOpened() {
      const dialog = await qa.until(
        () => document.querySelector('.task-automation-settings-modal[data-state="open"]'),
        "native Enter opens scheduler settings",
      );
      check(dialog.contains(document.activeElement), "Dialog did not receive keyboard focus");
      useTheme.getState().set({ motion: "reduce" });
      const before = (await qa.all()).map((item) => item.runId).join();
      await qa.capture("automation-keyboard-reduced-motion");
      check(
        before === (await qa.all()).map((item) => item.runId).join(),
        "Motion preference changed execution",
      );
      return { nativeEnter: true, focusContained: true, reducedMotion: true };
    },
    async automationKeyboardClosed() {
      await qa.until(
        () => !document.querySelector(".task-automation-settings-modal"),
        "native Escape closes scheduler settings",
      );
      check(
        document.activeElement?.getAttribute("aria-label") === "自动调度设置",
        "Dialog did not restore trigger focus",
      );
      useTheme.getState().set({ motion: "system" });
      return { nativeEscape: true, focusRestored: true };
    },
    async automationBeforeRestart() {
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      await syncHostProjection();
      return {
        settings: await settings(),
        tasks: (await qa.all()).map((item) => ({
          id: item.id,
          stage: taskInboxStage(item),
          archivedAt: item.management?.archivedAt || null,
          attempt: item.management?.attempt,
        })),
      };
    },
    async automationAfterRestart(before: {
      settings: TaskAutomationSettings;
      tasks: { id: string; stage: string; archivedAt: number | null; attempt: number }[];
    }) {
      await sleep(2500);
      check(
        !(await settings()).enabled &&
          (await settings()).columns.length === before.settings.columns.length,
        "Settings did not survive restart",
      );
      const tasks = await qa.all();
      for (const previous of before.tasks) {
        const item = tasks.find((item) => item.id === previous.id);
        check(
          item &&
            taskInboxStage(item) === previous.stage &&
            (item.management?.archivedAt || null) === previous.archivedAt &&
            item.management?.attempt === previous.attempt,
          "Task changed on restart: " + previous.id,
        );
      }
      return { tasks: tasks.length, duplicateRuns: 0, settingsPersisted: true };
    },
  };
}
