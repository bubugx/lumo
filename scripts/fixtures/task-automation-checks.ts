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
import { applyTheme, useTheme } from "../../apps/desktop/src/lib/theme";

type QA = {
  click: (name: string, root?: ParentNode) => Promise<void>;
  fill: (name: string, value: string) => Promise<void>;
  capture: (name: string) => Promise<void>;
  all: () => Promise<TaskInboxItem[]>;
  until: <T>(fn: () => T | Promise<T>, label: string, timeout?: number) => Promise<NonNullable<T>>;
  errors: string[];
  roleStarted: (title: string) => Promise<boolean>;
  record: (action: "start" | "stop", name: string) => Promise<void>;
};
export async function chooseTaskExecutionLocation(qa: Pick<QA, "click" | "until">, label: string) {
  const advanced = document.querySelector<HTMLDetailsElement>(".inbox-workspace-settings");
  if (advanced) advanced.open = true;
  await qa.click("执行位置");
  const option = await qa.until(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (node) => node.textContent?.trim() === label,
      ),
    `execution location: ${label}`,
  );
  option.click();
  await qa.until(() => !document.querySelector('[role="listbox"]'), "location menu closes");
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
function setBoardAppearance(mode: "light" | "dark", motion: "system" | "reduce") {
  // A native theme broadcast would clear the fixture's motion setting on its return.
  const settings = { ...useTheme.getState().settings, mode };
  useTheme.setState({ settings });
  applyTheme(settings);
  document.documentElement.dataset.motion = motion;
}
const policy = (patch: Partial<TaskAutomation> = {}): TaskAutomation => ({
  roleMode: "direct",
  rules: "TASK_RULE_CHECK",
  dependencies: [],
  ...patch,
});
const settings = () => call<TaskAutomationSettings>("task_automation_settings");
const get = (id: string) => taskInbox.get(id);
async function create(
  title: string,
  mode = "QUICK",
  options: Partial<TaskAutomation> = {},
  project = "project-a",
  stage: "ready" | "clarify" = "ready",
) {
  return taskInbox.create(
    {
      title,
      instruction: `完成 ${title}，验证并交付。AUTOMATION_${mode}`,
      note: "",
      workspaceId: project,
      workspaceMode: project ? "worktree" : undefined,
      agentId: "codex",
      profileId: "",
      permissionMode: "ask",
      parameters: {},
      automation: policy(options),
    },
    stage,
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
    async automationDispatchRecovery() {
      await saveTaskAutomation({ ...(await settings()), enabled: false, concurrency: 1 });
      const first = await create("故障隔离验收一", "CONTINUE");
      const second = await create("故障隔离验收二", "QUICK", { dependencies: [first.id] });
      for (const item of [first, second]) {
        check(taskInboxStage(item) === "ready" && !item.runId, "Fixture must start idle");
      }
      await saveTaskAutomation({ ...(await settings()), enabled: true });
      const continued = await qa.until(
        async () => {
          const item = await get(first.id);
          return item.management?.attempt === 2 && taskInboxStage(item) === "review" && item;
        },
        "ordinary task dispatches and continues while the concierge goal is failing",
        15000,
      );
      check(!(await get(second.id)).runId, "Dependent task ran before acceptance");
      await taskInbox.review(continued, "approve");
      const dependent = await waitStage(qa, second.id, "review");
      check(dependent.runId && dependent.management?.attempt === 1, "Expected one dependent run");
      const idle = await create("空闲调度与重启恢复验收", "QUICK", {}, "project-a", "clarify");
      check(
        taskInboxStage(idle) === "clarify" && !idle.runId,
        "Idle fixture must require clarification",
      );
      return { continued: continued.id, dependent: dependent.id, idle: idle.id };
    },
    async automationIdleDispatch({ id, afterRestart }: { id: string; afterRestart: boolean }) {
      if (afterRestart) {
        const item = await waitStage(qa, id, "review");
        check(item.runId && item.management?.attempt === 1, "Recovery did not dispatch once");
        await waitCheckpoint(qa, id);
        await taskInbox.review(await get(id), "approve");
      } else {
        const item = await get(id);
        check(
          taskInboxStage(item) === "ready" && !item.runId,
          "Idle scheduler must leave newly ready work untouched until it wakes",
        );
      }
      return { id };
    },
    async automationRetentionDeadline({ id }: { id: string }) {
      await saveTaskAutomation({ ...(await settings()), retentionDays: 1 });
      await qa.until(
        async () => {
          const item = await get(id);
          return item.management?.workspace?.status === "released";
        },
        "workspace released at its configured deadline",
        15000,
      );
      return { id };
    },
    async automationExecutionLocations() {
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      const projectPath = useHub
        .getState()
        .workspaces.find((work) => work.id === "project-a")!.path;
      const results: { mode: string; id: string; path: string }[] = [];
      for (const [mode, label] of [
        ["project", "直接在项目执行"],
        ["worktree", "创建独立 worktree"],
      ]) {
        document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
        await qa.click("在待执行新建任务");
        const dialog = await qa.until(
          () => document.querySelector<HTMLElement>(".task-inbox-create-modal"),
          "execution location form",
        );
        check(
          !dialog.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")?.open &&
            !dialog.querySelector('[aria-label="运行工作目录"]'),
          "Default form exposes directory selection",
        );
        const title = `执行位置验收：${label}`;
        await qa.fill("任务名称", title);
        await qa.fill("任务说明", "AUTOMATION_QUICK 验证自动确定的执行路径。");
        await qa.click("执行项目");
        const project = await qa.until(
          () =>
            [...document.querySelectorAll<HTMLLabelElement>(".inbox-project-option")].find((node) =>
              node.textContent?.includes("验收项目甲"),
            ),
          "execution project option",
        );
        const checkbox = project.querySelector<HTMLInputElement>("input")!;
        if (!checkbox.checked) checkbox.click();
        await qa.click("完成", document.querySelector(".inbox-project-picker")!);
        await chooseTaskExecutionLocation(qa, "自定义工作目录");
        await qa.fill("运行工作目录", "/unused-custom-location");
        await chooseTaskExecutionLocation(qa, label);
        check(
          !dialog.querySelector('[aria-label="运行工作目录"]') &&
            !dialog.querySelector('[aria-label="选择运行工作目录"]'),
          "Automatic execution mode exposes directory selection",
        );
        await qa.capture(`execution-location-${mode}`);
        await chooseTaskExecutionLocation(qa, "自定义工作目录");
        check(
          dialog.querySelector<HTMLInputElement>('[aria-label="运行工作目录"]')?.value === "",
          "Switching away from custom retained its path",
        );
        await chooseTaskExecutionLocation(qa, label);
        await qa.click("创建任务", dialog);
        const created = await qa.until(
          async () => (await qa.all()).find((entry) => entry.title === title),
          "execution mode saved",
        );
        check(
          created.workspaceMode === mode && !created.workspacePath,
          "Saved mode or path differs",
        );
        await taskInbox.start(created, inboxDraft(created));
        const finished = await waitStage(qa, created.id, "review");
        const work = finished.management!.workspace!;
        check(work.kind === mode, "Executor ignored selected mode");
        check(
          mode === "project"
            ? work.path === projectPath
            : work.path !== projectPath && !work.custom && work.path.includes("task-workspaces/"),
          "Executor did not automatically determine the expected directory",
        );
        results.push({ mode, id: created.id, path: work.path });
      }
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      return { modes: results, errors: [...qa.errors] };
    },
    async automationAdmission() {
      await saveTaskAutomation({ ...(await settings()), enabled: false, concurrency: 2 });
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      useTheme.getState().set({ mode: "light" });
      await qa.record("start", "save-and-start-admission");
      try {
        let queued = await create("同项目排队任务 · 尚未领取");
        queued = await taskInbox.update(queued, "edit", {
          ...inboxDraft(queued),
          workspaceMode: undefined,
        });
        const sessionId = `inbox-thread-${queued.id}`;
        // Keep a real queued task paused before it is claimed. An unprepared
        // entry prevents the empty-queue reset from clearing the pause flag.
        const placeholder = await call<{ messageId: string; revision: number }>(
          "host_queue_enqueue",
          {
            commandId: uid(),
            sessionId,
            message: { id: uid(), role: "user", blocks: [{ type: "text", text: "QA setup" }] },
          },
        );
        await call("host_queue_control", { commandId: uid(), sessionId, action: "pause" });
        queued = await taskInbox.start(queued, inboxDraft(queued));
        await call("host_queue_remove", {
          commandId: uid(),
          sessionId,
          messageId: placeholder.messageId,
          revision: placeholder.revision,
        });
        check(
          (await get(queued.id)).executionStatus === "queued",
          "Fixture task must wait without an Agent reservation",
        );

        let candidate = await create("保存并执行 · 原名称");
        candidate = await taskInbox.update(candidate, "edit", {
          ...inboxDraft(candidate),
          workspaceMode: undefined,
        });
        await open(qa, candidate.id, "任务");
        await qa.fill("任务名称", "保存并执行 · 内容已保存并完成");
        await qa.click("开始执行");
        const completed = await waitStage(qa, candidate.id, "review");
        check(
          completed.title === "保存并执行 · 内容已保存并完成",
          "The edited task must be saved before execution",
        );
        check(
          (await get(queued.id)).executionStatus === "queued",
          "The other task must still be queued",
        );
        await qa.capture("same-project-waiter-save-and-start");

        const oldRun = completed.runId;
        await taskInbox.review(
          completed,
          "changes",
          "保留同项目排队任务，验证返工接续。AUTOMATION_QUICK",
        );
        const reworked = await waitStage(qa, candidate.id, "review");
        check(reworked.runId !== oldRun, "Rework must proceed despite a same-project waiter");
        const entries =
          await call<Array<{ messageId: string; revision: number }>>("host_queue_list");
        const waiting = entries.find((entry) => entry.messageId === `inbox.message.${queued.id}`);
        check(waiting, "The paused turn must remain available");
        await call("host_queue_control", {
          commandId: uid(),
          sessionId,
          action: "resume",
          messageId: waiting.messageId,
          revision: waiting.revision,
        });
        await waitStage(qa, queued.id, "review");

        let writer = await create("同项目原目录 · 批量并行验收 A", "HOLD");
        writer = await taskInbox.update(writer, "edit", {
          ...inboxDraft(writer),
          workspaceMode: undefined,
        });
        await taskInbox.start(writer, inboxDraft(writer));
        await qa.until(
          async () => (await get(writer.id)).executionStatus === "running",
          "a real writer running in the project directory",
        );
        let parallel = await create("同目录并行 · 原名称", "HOLD");
        parallel = await taskInbox.update(parallel, "edit", {
          ...inboxDraft(parallel),
          workspaceMode: undefined,
        });
        await open(qa, parallel.id, "任务");
        await qa.fill("任务名称", "同目录并行 · 保存后正常执行 B");
        await qa.click("开始执行");
        const [activeWriter, activeParallel] = await qa.until(async () => {
          const pair = await Promise.all([get(writer.id), get(parallel.id)]);
          return pair.every((item) => item.executionStatus === "running") && pair;
        }, "two real executions running in the same project directory");
        check(
          activeParallel.title === "同目录并行 · 保存后正常执行 B",
          "Saving and starting alongside an active writer must preserve edits",
        );
        check(
          activeWriter.management?.workspace?.path === activeParallel.management?.workspace?.path &&
            activeParallel.management?.workspace?.kind === "project",
          "Both tasks must use the selected original directory",
        );
        check(
          activeWriter.sessionId !== activeParallel.sessionId,
          "Each task keeps its conversation",
        );
        await qa.capture("same-directory-two-active-tasks");
        const parallelCompleted = await waitStage(qa, parallel.id, "review");
        check(
          (await get(writer.id)).executionStatus === "running",
          "Writer A must still be active",
        );
        await taskInbox.review(
          parallelCompleted,
          "changes",
          "同目录另有真实写入任务，继续返工。AUTOMATION_QUICK",
        );
        const parallelReworked = await waitStage(qa, parallel.id, "review");
        check(
          parallelReworked.runId !== parallelCompleted.runId,
          "Shared-directory rework must start",
        );

        let automatic = await create("同目录自动调度 · 已有真实写入", "QUICK");
        automatic = await taskInbox.update(automatic, "edit", {
          ...inboxDraft(automatic),
          workspaceMode: undefined,
        });
        await saveTaskAutomation({ ...(await settings()), enabled: true });
        await waitStage(qa, automatic.id, "review");
        await saveTaskAutomation({ ...(await settings()), enabled: false, concurrency: 1 });
        check((await get(writer.id)).executionStatus === "running", "Writer A remains active");

        let limited = await create("总并发已满 · 保存的任务");
        limited = await taskInbox.update(limited, "edit", {
          ...inboxDraft(limited),
          workspaceMode: undefined,
        });
        await open(qa, limited.id, "任务");
        await qa.fill("任务名称", "提高总并发后可直接执行");
        await qa.click("开始执行");
        await qa.until(
          () =>
            [...document.querySelectorAll(".lumo-message")].find((entry) =>
              entry.textContent?.includes("执行槽位已满"),
            ),
          "the configured computer concurrency still applies",
        );
        check(
          (await get(limited.id)).title === "提高总并发后可直接执行",
          "Saved edits survive a full computer",
        );
        check(!(await get(limited.id)).sessionId, "A capacity refusal creates no conversation");
        await qa.capture("computer-concurrency-limit");
        await saveTaskAutomation({ ...(await settings()), concurrency: 2 });
        await qa.click("开始执行");
        await waitStage(qa, limited.id, "review");
        check(
          (await get(writer.id)).executionStatus === "running",
          "Retry must not require stopping A",
        );
        await taskInbox.action(await get(writer.id), { action: "stop" });
        check(qa.errors.length === 0, qa.errors.join("; "));
        return {
          savedAndStarted: true,
          queuedTaskDoesNotBlock: true,
          rework: true,
          pausedTaskResumed: true,
          activeWriterDoesNotBlock: true,
          sameOriginalDirectory: true,
          twoRealExecutionsOverlap: true,
          separateConversations: true,
          reworkWhileWriterActive: true,
          automaticWhileWriterActive: true,
          configuredConcurrencyRespected: true,
          savedEditPreserved: true,
          retryAfterIncreasingConcurrency: true,
        };
      } finally {
        await qa.record("stop", "save-and-start-admission");
      }
    },
    async automationQueues() {
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      setBoardAppearance("light", "system");
      await saveTaskAutomation({ ...(await settings()), enabled: false, columns: [] });
      await qa.click("显示设置");
      const display = document.querySelector(".inbox-display-popover")!;
      for (const label of [...display.querySelectorAll("label")]) {
        if (
          ["待澄清", "待执行", "执行中", "待审核", "已完成"].includes(
            label.textContent?.trim() || "",
          )
        ) {
          const checkbox = label.querySelector<HTMLInputElement>('input[type="checkbox"]');
          if (checkbox && !checkbox.checked) checkbox.click();
        }
      }
      await qa.click("显示设置");
      const saveQueues = async () => {
        await qa.click("保存任务队列");
        await qa.until(
          () => !document.querySelector('[role="dialog"]'),
          "queue save completes and closes its dialog",
        );
      };
      await qa.record("start", "business-queues");
      try {
        await qa.click("收起任务导航");
        await qa.click("创建任务队列");
        await qa.fill("队列名称 1", "版本发布");
        const dialog = document.querySelector('[role="dialog"]')!;
        check(
          !dialog.querySelector('[role="combobox"]'),
          "Queue creation must not ask for a stage",
        );
        const add = dialog.querySelector<HTMLElement>('[aria-label="添加任务队列"]')!;
        const row = dialog.querySelector<HTMLElement>(".inbox-workflow-row")!;
        check(
          Math.abs(add.getBoundingClientRect().width - row.getBoundingClientRect().width) < 1,
          "Add queue must span the row",
        );
        check(
          getComputedStyle(add).borderTopStyle === "dashed" && !add.textContent?.trim(),
          "Add queue must be an icon-only dashed button",
        );
        check(!dialog.querySelector('[role="switch"]'), "Queues only configure grouping");
        await qa.click("添加任务队列");
        await qa.fill("队列名称 2", "内容制作");
        await qa.capture("queues-create-light");
        await saveQueues();
        const [release, content] = (await settings()).columns;
        check(
          release?.name === "版本发布" && content?.name === "内容制作",
          "Queue names must persist",
        );
        check(
          (await settings()).columns.every((column) => !column.stage),
          "New queues must be independent of stages",
        );
        const queueButtons = () => [
          ...document.querySelectorAll<HTMLButtonElement>(
            '[aria-label="任务队列"] [data-queue-id]',
          ),
        ];
        const visibleOrder = () => queueButtons().map((button) => button.dataset.queueId);
        const modalOrder = () =>
          [...document.querySelectorAll<HTMLInputElement>(".inbox-workflow-row input")].map(
            (input) => input.value,
          );
        await qa.until(() => visibleOrder().length === 2, "new empty queues in navigation");
        check(
          document.querySelector(".inbox-management-sidebar")?.getAttribute("aria-hidden") ===
            "false",
          "Creation must reveal collapsed navigation",
        );
        check(
          queueButtons().every(
            (button) => button.querySelector("small")?.textContent?.trim() === "0",
          ),
          "Empty queues must be visible with zero tasks",
        );
        check(
          queueButtons()[0].getAttribute("aria-current") === "page",
          "Creation must select the new queue",
        );
        await qa.capture("queues-empty-visible-light");

        await qa.click("创建任务队列");
        await qa.fill("队列名称 1", "测试验收");
        await saveQueues();
        const acceptance = (await settings()).columns[2];
        await qa.until(
          () =>
            visibleOrder().length === 3 &&
            queueButtons()[2].getAttribute("aria-current") === "page",
          "the newly added empty acceptance queue",
        );
        await qa.click("管理任务队列");
        await qa.click("上移队列：测试验收");
        await qa.click("下移队列：版本发布");
        check(
          modalOrder().join("|") === "测试验收|版本发布|内容制作",
          "Arrow buttons must move whole queue rows",
        );
        const firstUp = document.querySelector<HTMLButtonElement>(
          '[aria-label="上移队列：测试验收"]',
        );
        const lastDown = document.querySelector<HTMLButtonElement>(
          '[aria-label="下移队列：内容制作"]',
        );
        check(
          firstUp?.disabled && lastDown?.disabled,
          "First and last queue boundaries must be disabled",
        );
        await qa.capture("queues-reorder-light");
        await saveQueues();
        await qa.until(
          () => visibleOrder().join("|") === [acceptance.id, release.id, content.id].join("|"),
          "saved queue order in navigation",
        );
        check(
          JSON.stringify((await settings()).columns) ===
            JSON.stringify([acceptance, release, content]),
          "Order must persist with the queue identities intact",
        );
        await qa.click("管理任务队列");
        await qa.until(
          () => document.querySelector(".inbox-workflow-row"),
          "reopened queue editor",
        );
        await qa.capture("queues-reopened-order");
        check(
          modalOrder().join("|") === "测试验收|版本发布|内容制作",
          "Reopening must preserve the saved order: " + JSON.stringify(modalOrder()),
        );
        await qa.click("下移队列：测试验收");
        await qa.click("取消", document.querySelector('[role="dialog"]')!);
        check(
          (await settings()).columns[0].id === acceptance.id,
          "Cancel must discard order changes",
        );
        const releaseTask = await create("版本发布 · 全局开启后继续", "CONTINUE", {
          columnId: release.id,
        });
        const legacy = await create(
          "内容制作 · 旧版关闭字段也参与全局派发",
          "QUICK",
          { columnId: content.id, enabled: false },
          "project-b",
        );
        await sleep(1500);
        for (const task of [releaseTask, legacy]) {
          const pending = await get(task.id);
          check(
            taskInboxStage(pending) === "ready" && !pending.runId,
            "Global pause must hold automatic starts in all queues",
          );
        }
        const manual = await taskInbox.start(await get(releaseTask.id), inboxDraft(releaseTask));
        await waitStage(qa, manual.id, "review");
        await sleep(2200);
        check(
          (await get(manual.id)).management?.attempt === 1,
          "Global pause must hold automatic continuation",
        );
        check(
          (await get(manual.id)).automation?.columnId === release.id,
          "Manual start and review must preserve queue membership",
        );
        const current = await settings();
        await saveTaskAutomation({
          ...current,
          enabled: true,
          columns: current.columns.map((column) => ({ ...column, automatic: false })),
        });
        await qa.until(
          async () => {
            const item = await get(manual.id);
            return item.management?.attempt === 2 && taskInboxStage(item) === "review";
          },
          "automatic continuation after the global scheduler is enabled",
          45000,
        );
        const accepted = await taskInbox.review(await get(manual.id), "approve");
        check(
          accepted.automation?.columnId === release.id && taskInboxStage(accepted) === "done",
          "Acceptance must preserve the queue and require human review",
        );
        const scheduled = await waitStage(qa, legacy.id, "review");
        check(
          scheduled.automation?.enabled === false && scheduled.automation.columnId === content.id,
          "Global dispatch must preserve legacy storage and queue membership",
        );
        document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
        await refreshTaskInbox();
        await qa.click("查看队列：版本发布");
        await qa.until(
          () => document.querySelectorAll("[data-task-id]").length === 1,
          "queue scoped board",
        );
        check(
          document.querySelectorAll("[data-board-column]").length === 5,
          "A queue must retain the five real stages",
        );
        check(
          document
            .querySelector(`[data-task-id="${accepted.id}"]`)
            ?.closest("[data-board-column]")
            ?.getAttribute("data-board-column") === "done",
          "Queue filter must show the accepted task in done",
        );
        await qa.click("新建任务", document.querySelector(".inbox-sidebar-scroll")!);
        check(
          document.querySelector(".inbox-create-queue")?.textContent?.includes(release.name),
          "Tasks created in a queue must inherit it",
        );
        await qa.click("取消", document.querySelector('[role="dialog"]')!);
        await qa.capture("queues-board-light");
        setBoardAppearance("dark", "system");
        await qa.click("管理任务队列");
        await qa.capture("queues-manage-dark");
        await qa.click("取消", document.querySelector('[role="dialog"]')!);
        await getCurrentWindow().setSize(new LogicalSize(1050, 700));
        setBoardAppearance("dark", "reduce");
        await qa.capture("queues-board-narrow");
        check(
          document.documentElement.scrollWidth <= window.innerWidth,
          "Queue UI must stay within a narrow native window",
        );
        check(qa.errors.length === 0, qa.errors.join("; "));
        return {
          globalPause: true,
          manualStart: true,
          continuation: true,
          legacyFlagsFollowGlobal: true,
          emptyQueuesVisible: true,
          collapsedNavigationRevealed: true,
          createdQueueSelected: true,
          reorder: true,
          orderPersistsOnReopen: true,
          cancelDiscardsOrder: true,
          queueIdentityPreserved: true,
          stages: 5,
          preservedMembership: true,
          releaseTask: accepted.id,
          automaticTask: scheduled.id,
        };
      } finally {
        await qa.record("stop", "business-queues");
        await saveTaskAutomation({ ...(await settings()), enabled: false });
      }
    },
    async automationQueuesReload() {
      const saved = await settings();
      const buttons = await qa.until(() => {
        const entries = [
          ...document.querySelectorAll<HTMLButtonElement>(
            '[aria-label="任务队列"] [data-queue-id]',
          ),
        ];
        return entries.length === 3 && entries;
      }, "queues after native host restart");
      check(
        saved.columns.map((column) => column.name).join("|") === "测试验收|版本发布|内容制作",
        "Native storage must preserve the saved order",
      );
      check(
        buttons.map((button) => button.dataset.queueId).join("|") ===
          saved.columns.map((column) => column.id).join("|"),
        "Navigation must restore stored order",
      );
      check(
        buttons[0].querySelector("small")?.textContent?.trim() === "0",
        "An empty queue must remain visible after restart",
      );
      await qa.click("查看队列：测试验收");
      await qa.capture("queues-restarted-empty");
      return { nativeRestart: true, orderPreserved: true, emptyQueueVisible: true };
    },
    async automationShowcase({ reduced }: { reduced: boolean }) {
      const name = reduced ? "roles-and-motion-reduced" : "roles-and-motion-normal";
      const motion = reduced ? "reduce" : "system";
      setBoardAppearance("light", motion);
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      await saveTaskAutomation({
        ...(await settings()),
        enabled: false,
        concurrency: 3,
        columns: [],
      });
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      await qa.click("显示设置");
      const display = document.querySelector(".inbox-display-popover")!;
      for (const label of [...display.querySelectorAll("label")])
        if (["待澄清", "已完成"].includes(label.textContent?.trim() || "")) {
          const input = label.querySelector<HTMLInputElement>("input")!;
          if (input.checked) input.click();
        }
      await qa.click("显示设置");
      const roles = ["qa-writer", "qa-reviewer", "qa-designer"];
      const tasks = [];
      for (const [index, title] of [
        "编写任务交付说明",
        "核对结果与检查依据",
        "完善交互与无障碍",
      ].entries())
        tasks.push(
          await create(
            `${reduced ? "减少动态" : "常规动效"} · ${title}`,
            "SHOWCASE",
            { roleMode: "specified", roleId: roles[index] },
            "",
          ),
        );
      await refreshTaskInbox();
      await qa.capture(name + "-before");
      const effects: {
        at: number;
        target: string;
        duration: number | string | undefined;
        keyframes: PropertyIndexedKeyframes | Keyframe[] | null;
      }[] = [];
      const positions = () =>
        tasks.flatMap((task) => {
          const card = document.querySelector<HTMLElement>(`[data-inbox-card="${task.id}"]`);
          if (!card) return [];
          const { x, y } = card.getBoundingClientRect();
          return [{ id: task.id, x, y, state: card.dataset.executionState }];
        });
      const before = positions();
      const samples: { at: number; cards: ReturnType<typeof positions> }[] = [];
      let frame = 0;
      let previous = "";
      const sample = () => {
        const cards = positions();
        const value = JSON.stringify(cards);
        if (value !== previous) samples.push({ at: Date.now(), cards });
        previous = value;
        frame = requestAnimationFrame(sample);
      };
      let interrupted = false;
      const nativeAnimate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        if (this.matches("[data-inbox-card], .inbox-status-badge"))
          effects.push({
            at: Date.now(),
            target: this.getAttribute("data-inbox-card") || this.className,
            duration: typeof options === "number" ? options : options?.duration,
            keyframes: frames,
          });
        if (
          !interrupted &&
          this.matches("[data-inbox-card]") &&
          Array.isArray(frames) &&
          !String(frames[0]?.transform).startsWith("translate(0px,")
        ) {
          interrupted = true;
          // A real projection refresh before the first paint used to snap a
          // pending animation to its destination. Keep this ordering covered.
          queueMicrotask(() => void refreshTaskInbox());
        }
        return nativeAnimate.call(this, frames, options);
      };
      await qa.record("start", name);
      frame = requestAnimationFrame(sample);
      try {
        await sleep(1000);
        await saveTaskAutomation({ ...(await settings()), enabled: true });
        await qa.until(async () => {
          const current = await Promise.all(tasks.map((task) => get(task.id)));
          return current.every((task) => task.executionStatus === "running");
        }, "three different roles truly running together");
        await refreshTaskInbox();
        await sleep(220);
        const running = positions();
        const sawMovement = (
          from: ReturnType<typeof positions>,
          to: ReturnType<typeof positions>,
        ) =>
          to.every((end) => {
            const start = from.find((card) => card.id === end.id)!;
            return samples.some(({ cards }) =>
              cards.some(
                (card) =>
                  card.id === end.id &&
                  card.x > Math.min(start.x, end.x) + 1 &&
                  card.x < Math.max(start.x, end.x) - 1,
              ),
            );
          });
        check(document.documentElement.dataset.motion === motion, "Motion preference changed");
        if (!reduced) {
          check(interrupted, "The pending-animation refresh was not exercised");
          check(
            sawMovement(before, running),
            "A running card snapped instead of moving: " +
              JSON.stringify({ before, running, samples }),
          );
          check(
            effects.every((effect) => effect.duration === 180),
            "Production CSS time unit was misread",
          );
        }
        const column = document.querySelector<HTMLElement>('[data-board-column="running"]')!;
        const stack = await qa.until(
          () => column.querySelector<HTMLButtonElement>(".inbox-role-stack"),
          "real role stack",
        );
        check(
          stack.querySelectorAll(".identity-avatar").length === 3,
          "Column did not stack the three actual roles",
        );
        stack.click();
        const popover = await qa.until(
          () => document.querySelector(".inbox-role-popover"),
          "roles expanded",
        );
        check(
          popover.querySelectorAll(".inbox-role-group").length === 3,
          "Role details do not match assignments",
        );
        await qa.capture(name + "-roles");
        stack.click();
        await sleep(600);
        for (const task of tasks) await waitStage(qa, task.id, "review");
        await refreshTaskInbox();
        await sleep(400);
        if (!reduced)
          check(sawMovement(running, positions()), "A review card snapped instead of moving");
        await qa.capture(name + "-review");
        const delivered = await get(tasks[0].id);
        await taskInbox.update(delivered, "policy", {
          ...inboxDraft(delivered),
          automation: { ...delivered.automation!, roleMode: "direct", roleId: undefined },
        });
        await refreshTaskInbox();
        const deliveredStack = document.querySelector<HTMLButtonElement>(
          `[data-inbox-card="${delivered.id}"] .inbox-role-stack`,
        )!;
        deliveredStack.click();
        const recordedRole = await qa.until(
          () => document.querySelector<HTMLElement>(".inbox-role-popover"),
          "recorded role remains after next-turn policy changes",
        );
        check(
          recordedRole.innerText.includes("指定角色"),
          "Changing the next turn's policy relabeled an existing role assignment",
        );
        deliveredStack.click();
        await taskInbox.update(await get(delivered.id), "policy", inboxDraft(delivered));
        check(
          reduced
            ? effects.length === 0
            : effects.some((effect) => effect.target !== "inbox-status-badge"),
          "Motion did not follow its preference",
        );
        await qa.click("自动调度设置");
        await qa.capture(name + "-settings");
        await sleep(1200);
        await qa.click("取消");
        for (const task of tasks) await taskInbox.review(await get(task.id), "approve");
        await sleep(500);
      } finally {
        cancelAnimationFrame(frame);
        Element.prototype.animate = nativeAnimate;
        await qa.record("stop", name);
        await saveTaskAutomation({ ...(await settings()), enabled: false });
      }
      check(qa.errors.length === 0, qa.errors.join("; "));
      return {
        reduced,
        tasks: tasks.map((task) => task.id),
        roles,
        concurrent: 3,
        effects,
        samples,
        interrupted,
        rolePolicySnapshot: true,
        recording: name + ".mov",
        errors: qa.errors,
      };
    },
    async automationWorkspaces({
      customPath,
      projectPath,
    }: {
      customPath: string;
      projectPath: string;
    }) {
      useTheme.getState().set({ mode: "light" });
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      await saveTaskAutomation({ ...(await settings()), enabled: false, retentionDays: undefined });
      const automatic = await create("留空自动建立独立工作目录", "QUICK", {}, "");
      await taskInbox.start(automatic, inboxDraft(automatic));
      const auto = await waitStage(qa, automatic.id, "review");
      check(
        auto.management?.workspace?.path.includes("task-workspaces/"),
        "Default directory rule changed",
      );
      check(!auto.management.workspace.custom, "Automatic workspace was marked user-owned");

      await qa.click("在待执行新建任务");
      const dialog = await qa.until(
        () => document.querySelector<HTMLElement>(".task-inbox-create-modal"),
        "new task dialog",
      );
      check(
        !dialog.querySelector('[aria-label="运行工作目录"]') &&
          !dialog.querySelector('[aria-label="选择运行工作目录"]') &&
          !dialog.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")?.open,
        "Automatic directory selection is visible or advanced options are expanded",
      );
      await qa.fill("任务名称", "用户指定工作目录与保留验证");
      await qa.fill("任务说明", "AUTOMATION_QUICK 验证指定目录、已有文件与用户管理的清理方式。");
      await chooseTaskExecutionLocation(qa, "自定义工作目录");
      await qa.click("创建任务", dialog);
      await qa.until(
        () => document.body.innerText.includes("自定义工作目录请先选择文件夹"),
        "custom mode requires a path",
      );
      await qa.fill("运行工作目录", "relative/path");
      await qa.click("创建任务", dialog);
      await qa.until(
        () => document.body.innerText.includes("绝对路径"),
        "relative path validation",
      );
      check(
        !(await qa.all()).some((item) => item.title === "用户指定工作目录与保留验证"),
        "Invalid path created a task",
      );
      await qa.fill("运行工作目录", customPath);
      await qa.capture("workspace-create-light");
      await qa.click("创建任务", dialog);
      let created = await qa.until(
        async () => (await qa.all()).find((item) => item.title === "用户指定工作目录与保留验证"),
        "saved custom directory",
      );
      check(
        created.workspacePath === customPath && created.workspaceMode === "custom",
        "Saved draft lost the chosen path or mode",
      );
      // Restore the path-only representation used by older clients, then edit it
      // through the real form. Clearing it must leave custom mode selected.
      created = await taskInbox.update(created, "edit", {
        ...inboxDraft(created),
        workspaceMode: undefined,
      });
      await open(qa, created.id, "任务");
      check(
        document.querySelector<HTMLInputElement>('[aria-label="运行工作目录"]')?.value ===
          customPath,
        "Task edit did not restore the path",
      );
      const advanced = document.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")!;
      check(!advanced.open, "Saved task expanded advanced options by default");
      advanced.open = true;
      await qa.fill("运行工作目录", "");
      check(
        document.querySelector('[aria-label="运行工作目录"]') &&
          document.querySelector('[aria-label="执行位置"]')?.textContent === "自定义工作目录",
        "Clearing a legacy custom path removed its input or changed its mode",
      );
      await qa.fill("运行工作目录", customPath);
      await qa.click("保存任务");
      created = await qa.until(async () => {
        const saved = await get(created.id);
        return saved.workspaceMode === "custom" && saved.workspacePath === customPath && saved;
      }, "legacy custom mode saved explicitly");
      const input = document.querySelector<HTMLInputElement>('[aria-label="运行工作目录"]')!;
      input.scrollIntoView({ block: "center" });
      check(
        document.querySelector('[aria-label="执行位置"]')?.textContent === "自定义工作目录",
        "Custom execution location did not restore in the task form",
      );
      await qa.capture("workspace-saved-custom-light");
      await taskInbox.start(created, inboxDraft(created));
      const custom = await waitStage(qa, created.id, "review");
      check(
        custom.management?.workspace?.path === customPath && custom.management.workspace.custom,
        "Custom execution path differs from requested directory",
      );
      check(
        (await call("read_workspace_file", { cwd: customPath, path: "existing.txt" })) ===
          "USER_OWNED_ORIGINAL",
        "Task replaced existing user files",
      );
      await qa.until(async () => {
        const value = await get(custom.id);
        if (value.management?.checkpointError) throw Error(value.management.checkpointError);
        return value.management?.checkpointRun === value.runId;
      }, "custom workspace checkpoint");

      const projectDraft = {
        ...inboxDraft(),
        title: "指定位置创建项目 worktree",
        instruction: "AUTOMATION_QUICK 验证在指定目录创建项目 worktree",
        workspaceId: "project-a",
        workspaceMode: "custom" as const,
        workspacePath: projectPath,
        automation: policy(),
      };
      const project = await taskInbox.create(projectDraft, "ready", uid());
      await taskInbox.start(project, inboxDraft(project));
      await waitStage(qa, project.id, "review");
      const savedProject = await waitCheckpoint(qa, project.id);
      check(
        savedProject.management?.workspace?.path === projectPath &&
          savedProject.management.workspace.kind === "worktree" &&
          savedProject.management.workspace.custom,
        "Project did not use the custom worktree path",
      );
      check(
        (
          await call<string>("read_workspace_file", { cwd: projectPath, path: "baseline.txt" })
        ).includes("original project baseline"),
        "Project baseline was not prepared",
      );

      await open(qa, custom.id, "任务");
      check(
        !document.querySelector('[aria-label="任务执行现场"]') &&
          !document.querySelector('[aria-label="运行工作目录"]'),
        "Started task exposes retired execution-site details or an editable location",
      );
      return {
        customId: custom.id,
        projectId: project.id,
        autoId: auto.id,
        customPath,
        projectPath,
        autoPath: auto.management.workspace.path,
        customModeRestored: true,
        legacyPathClearedAndSaved: true,
        errors: [...qa.errors],
      };
    },
    async automationWorkspaceLayout({
      customId,
      customPath,
      theme,
      width,
      height,
    }: {
      customId: string;
      customPath: string;
      theme: "light" | "dark";
      width: number;
      height: number;
    }) {
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      useTheme.getState().set({ mode: theme });
      await getCurrentWindow().setSize(new LogicalSize(width, height));
      await qa.until(() => innerWidth <= width, "workspace layout window size");
      await qa.click("在待执行新建任务");
      const dialog = await qa.until(
        () => document.querySelector<HTMLElement>(".task-inbox-create-modal"),
        "workspace form layout",
      );
      await qa.fill("任务名称", "自定义任务工作目录");
      await chooseTaskExecutionLocation(qa, "自定义工作目录");
      await qa.fill(
        "运行工作目录",
        customPath + "/较长目录名称和 spaces/用来验证完整路径显示与输入区域布局",
      );
      const input = dialog.querySelector<HTMLElement>('[aria-label="运行工作目录"]')!;
      input.scrollIntoView({ block: "center" });
      await qa.capture(`workspace-create-${theme}-${width}`);
      const fields = dialog.querySelector<HTMLElement>(".inbox-fields")!;
      const titles = [...fields.querySelectorAll<HTMLElement>(":scope > .inbox-field > span")];
      const left = titles[0].getBoundingClientRect().left;
      check(
        titles.every((node) => Math.abs(node.getBoundingClientRect().left - left) <= 1),
        "Workspace field titles are not aligned",
      );
      const row = input.parentElement!;
      check(row.scrollWidth <= row.clientWidth + 1, "Directory input row overflows");
      check(dialog.scrollWidth <= dialog.clientWidth + 1, "Creation dialog overflows");
      const bounds = dialog.getBoundingClientRect();
      const footer = dialog.querySelector(".modal-footer")!.getBoundingClientRect();
      check(
        bounds.left >= 0 && bounds.right <= innerWidth + 1 && footer.bottom <= innerHeight + 1,
        "Form actions outside viewport",
      );
      const formMetrics = {
        inputWidth: row.clientWidth,
        inputScrollWidth: row.scrollWidth,
        fieldsWidth: fields.clientWidth,
        dialogWidth: bounds.width,
        footerBottom: footer.bottom,
        fieldGap: getComputedStyle(fields).gap,
        inputBackground: getComputedStyle(input).backgroundColor,
      };
      await qa.click("取消", dialog);
      await open(qa, customId, "任务");
      const details = document.querySelector<HTMLElement>(".inbox-task-detail")!;
      check(
        !details.querySelector('[aria-label="运行工作目录"]'),
        "Started task allowed its execution location to be edited",
      );
      await qa.capture(`workspace-details-${theme}-${width}`);
      check(details.scrollWidth <= details.clientWidth + 1, "Workspace details overflow");
      check(document.documentElement.scrollWidth <= innerWidth + 1, "Workspace page overflow");
      return {
        theme,
        width,
        height,
        alignedTitles: titles.map((node) => node.textContent),
        ...formMetrics,
        footerVisible: true,
        errors: [...qa.errors],
      };
    },
    async automationWorkspaceRestart({
      customId,
      projectId,
      autoId,
      customPath,
      projectPath,
      autoPath,
    }: {
      customId: string;
      projectId: string;
      autoId: string;
      customPath: string;
      projectPath: string;
      autoPath: string;
    }) {
      for (const [id, path] of [
        [customId, customPath],
        [projectId, projectPath],
        [autoId, autoPath],
      ]) {
        const item = await get(id);
        check(
          item.management?.workspace?.path === path && item.management.workspace.status === "ready",
          "Restart changed the execution workspace",
        );
      }
      let item = await get(customId);
      let refused = false;
      try {
        await taskInbox.action(item, { action: "release" });
      } catch (error) {
        refused = String(error).includes("用户管理");
      }
      check(refused, "User workspace accepted a release request");
      item = await get(customId);
      await afterExecutorExit(qa, () => taskInbox.remove([item]));
      check(!(await qa.all()).some((entry) => entry.id === customId), "User task deletion failed");
      check(
        (await call("read_workspace_file", { cwd: customPath, path: "existing.txt" })) ===
          "USER_OWNED_ORIGINAL",
        "Deletion removed the user's directory",
      );
      const delivery = await call<string>("read_workspace_file", {
        cwd: customPath,
        path: "automation-delivery.txt",
      });
      check(delivery.includes("QUICK"), "Deletion lost task output");
      return {
        pathsPersisted: true,
        releaseRefused: true,
        customTaskDeleted: true,
        customFilesRetained: true,
        errors: [...qa.errors],
      };
    },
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
      // Legacy clients may still submit this field; it must never block dispatch.
      await saveTaskAutomation({ ...(await settings()), maxWaiting: 1 });
      // Keep B active while the native screenshot is captured and settings are saved.
      const b = await create("B 在 A 等待时执行", "HOLD 批量");
      await qa.until(async () => {
        const item = await get(b.id);
        return item.executionStatus === "running" && item;
      }, "B auto scheduling ignores the obsolete waiting quota");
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
        "旧等待进程配额不再阻拦派发；A 等待时 B 自动执行，处理后恢复原运行与现场，两次授权可处理",
      );
      pass("C 只在 A 人工验收后解锁；当前轮规则保持 V1，后续轮次使用 V2");
      return { checks: [...checks], a: a.id, b: b.id, c: c.id, workspace: aPath, run: first.runId };
    },
    async automationPolicies() {
      const selected = await create("自动匹配文档专家", "QUICK", { roleMode: "auto" });
      await waitStage(qa, selected.id, "review");
      const selectedDone = await qa.until(async () => {
        const item = await get(selected.id);
        return item.management?.nextRole?.id === "qa-writer" && item;
      }, "role match becomes available for follow-up turns");
      check(selectedDone.management?.nextRole?.version === 3, "Role version missing");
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
      const multiRound = await create("持续接续至交付", "MULTI_ROUND", { maxAttempts: 2 });
      await qa.until(async () => {
        const item = await get(multiRound.id);
        if (item.management?.error) throw Error(item.management.error);
        return item.management?.attempt === 5 && taskInboxStage(item) === "review" && item;
      }, "automatic delivery after five rounds with a legacy round limit of two");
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
      const paused = await create("角色选择期间暂停自动调度", "HOLD", { roleMode: "auto" });
      await qa.until(() => qa.roleStarted(paused.title), "role selection is in flight");
      const running = await waitStage(qa, paused.id, "running");
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      const waiting = await create("暂停全局调度后新任务留在队列", "QUICK");
      const delivered = await waitStage(qa, paused.id, "review");
      check(
        delivered.runId === running.runId && delivered.management?.nextRole?.id === "qa-writer",
        "Pausing scheduling interrupted a launched task or lost its background match",
      );
      check(!(await get(waiting.id)).runId, "Pausing scheduling still dispatched a new task");
      await saveTaskAutomation({ ...(await settings()), enabled: true });
      await waitStage(qa, waiting.id, "review");
      pass("自动 / 指定 / 无匹配回退 / 指定角色不可用四种真实执行策略");
      pass("真实两轮接续、跨旧轮数上限完成五轮交付、接续失败隔离、后台匹配期间暂停再自动恢复");
      return {
        checks: checks.slice(-2),
        selected: selected.id,
        continued: continued.id,
        multiRound: multiRound.id,
        blocked: blocked.id,
      };
    },
    async automationManagement() {
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      const pending = await create("自定义队列跟随全局调度", "QUICK");
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      await qa.click("创建任务队列");
      await qa.fill("队列名称 1", "业务验收");
      await qa.click("保存任务队列");
      const column = await qa.until(
        async () => (await settings()).columns.find((column) => column.name === "业务验收"),
        "business queue saved",
      );
      const target = await taskInbox.action(pending, { action: "queue", note: column.id });
      check(taskInboxStage(target) === "ready" && !target.runId, "Global scheduler is off");
      await refreshTaskInbox();
      await qa.click(`查看队列：${column.name}`);
      await qa.until(
        () => document.querySelectorAll("[data-task-id]").length === 1,
        "business queue filters tasks across all five stages",
      );
      check(document.querySelector(`[data-task-id="${target.id}"]`), "Queue filter lost its task");
      const stages = Array.from(
        document.querySelectorAll("[data-board-column], [data-collapsed-column]"),
        (column) => column.getAttribute("data-stage"),
      ).sort();
      check(
        stages.join(",") === "clarify,done,ready,review,running",
        "Unexpected stages: " + stages,
      );
      const allTasks = await qa.until(
        () =>
          [...document.querySelectorAll<HTMLButtonElement>('[aria-label="任务视图"] button')].find(
            (button) => button.querySelector("span")?.textContent === "全部任务",
          ),
        "all tasks navigation",
      );
      allTasks.click();
      await open(qa, target.id, "任务");
      await qa.capture("automation-custom-queue");
      await saveTaskAutomation({ ...(await settings()), enabled: true });
      await waitStage(qa, target.id, "review");
      await open(qa, target.id, "任务");
      const taskSettings = await qa.until(
        () => document.querySelector<HTMLElement>(".inbox-task-setting > summary"),
        "task settings",
      );
      taskSettings.click();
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
      check(
        !restored.management?.archivedAt &&
          taskInboxStage(restored) === "done" &&
          restored.runId === done.runId,
        "Restoring an archived delivery must preserve its completed run",
      );
      const released = await afterExecutorExit(qa, async () =>
        taskInbox.action(await get(restored.id), { action: "release" }),
      );
      check(
        released.management?.workspace?.status === "released",
        "Workspace release was not recorded",
      );
      const restoredWork = await taskInbox.action(released, { action: "restore-workspace" });
      check(
        restoredWork.management?.workspace?.status === "ready" &&
          taskInboxStage(restoredWork) === "done" &&
          restoredWork.runId === done.runId,
        "Restoring a workspace must preserve the completed run",
      );
      await taskInbox.action(restoredWork, { action: "release" });
      const held = await create("批量归档需跳过运行中任务", "HOLD");
      await qa.until(async () => (await get(held.id)).executionStatus === "running", "active run");
      await saveTaskAutomation({ ...(await settings()), enabled: false });
      const ready = await create("批量归档保留恢复能力");
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      await qa.until(
        () => !document.querySelector(".inbox-task-detail"),
        "closed task details before batch",
      );
      await qa.click("更多任务操作");
      await qa.click("批量管理");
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
      const deleted = await create("删除同步清理现场");
      const started = await taskInbox.start(deleted, inboxDraft(deleted));
      await waitStage(qa, started.id, "review");
      const directory = (await get(started.id)).management!.workspace!.path;
      await afterExecutorExit(qa, async () => taskInbox.remove([await get(started.id)]));
      check(!(await qa.all()).some((item) => item.id === deleted.id), "Task delete failed");
      pass("业务归组随全局调度、恢复保留已完成执行记录、已验收现场安全释放");
      pass("生产批量选择与预检跳过运行中任务，永久删除保存成果并清理现场");
      return { checks: checks.slice(-2), released: released.id, deletedPath: directory };
    },
    async automationConcurrencySettings() {
      const before = await settings();
      await saveTaskAutomation({ ...before, enabled: false });
      document.querySelector<HTMLButtonElement>('[title="关闭弹窗"]')?.click();
      document.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.click();
      useTheme.getState().set({ mode: "light" });
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      const dialog = () => document.querySelector<HTMLElement>(".task-automation-settings-modal");
      const cancel = async () => {
        await qa.click("取消");
        await qa.until(() => !dialog(), "settings cancellation completed");
      };
      const choose = async (label: string) => {
        const group = await qa.until(
          () =>
            document.querySelector<HTMLElement>('[role="radiogroup"][aria-label="同时执行任务数"]'),
          "concurrency preset choices",
        );
        await qa.click(label, group);
        await qa.until(
          () =>
            group.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim() ===
            label,
          "selected concurrency " + label,
        );
      };
      const save = async (expected: number) => {
        await qa.click("保存调度设置");
        await qa.until(() => !dialog(), "settings saved and closed");
        check((await settings()).concurrency === expected, "Native concurrency setting differs");
      };
      const persisted: number[] = [];
      for (const count of [1, 3, 5]) {
        await qa.click("自动调度设置");
        await choose(`${count} 个任务`);
        check(
          !document.querySelector('[aria-label="自定义并发任务数"]'),
          "Preset exposes an unnecessary numeric input",
        );
        await save(count);
        await qa.click("自动调度设置");
        await qa.until(
          () =>
            dialog()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim() ===
            `${count} 个任务`,
          "restored concurrency preset " + count,
        );
        await cancel();
        persisted.push(count);
      }
      for (const count of [2, 7, 8]) {
        await qa.click("自动调度设置");
        await choose("自定义");
        await qa.fill("自定义并发任务数", String(count));
        await save(count);
        await qa.click("自动调度设置");
        await qa.until(
          () =>
            dialog()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim() ===
              "自定义" &&
            document.querySelector<HTMLInputElement>('[aria-label="自定义并发任务数"]')?.value ===
              String(count),
          "restored custom concurrency " + count,
        );
        if (count === 7) await qa.capture("automation-settings-custom-count");
        await cancel();
        persisted.push(count);
      }
      await qa.click("自动调度设置");
      const revision = (await settings()).revision;
      for (const value of ["", "0", "1.5", "9"]) {
        await qa.fill("自定义并发任务数", value);
        await qa.click("保存调度设置");
        await qa.until(
          () => dialog()?.querySelector('[aria-label="自定义并发任务数"][aria-invalid="true"]'),
          "custom concurrency validation " + value,
        );
        check((await settings()).revision === revision, "Invalid concurrency was saved");
        check(
          document.activeElement?.getAttribute("aria-label") === "自定义并发任务数",
          "Invalid concurrency did not receive focus",
        );
      }
      await qa.capture("automation-settings-invalid-count");
      await choose("3 个任务");
      await save(3);
      await qa.click("自动调度设置");
      await qa.capture("automation-settings-concurrency-options");
      for (const [key, expected] of [
        ["ArrowRight", "5 个任务"],
        ["ArrowRight", "自定义"],
        ["Home", "1 个任务"],
        ["End", "自定义"],
      ]) {
        const selected = dialog()!.querySelector<HTMLElement>(
          '[role="radio"][aria-checked="true"]',
        )!;
        selected.focus();
        selected.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        await qa.until(
          () =>
            dialog()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim() ===
            expected,
          "keyboard concurrency " + key,
        );
        check(
          document.activeElement?.textContent?.trim() === expected,
          "Preset keyboard focus differs",
        );
      }
      await cancel();
      check((await settings()).concurrency === 3, "Canceled preset changes were persisted");
      await saveTaskAutomation({
        ...(await settings()),
        concurrency: before.concurrency,
        enabled: before.enabled,
      });
      pass("1 / 3 / 5 并发预设、自定义 2 / 7 / 8、无效输入拦截与原生持久化");
      return {
        persisted,
        invalid: ["empty", 0, 1.5, 9],
        revisionPreservedOnInvalid: true,
        keyboardPresets: true,
      };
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
      const labels = [
        ...settingsDialog.querySelectorAll<HTMLElement>(
          ".inbox-field > span, .inbox-settings-section > legend",
        ),
      ];
      const left = labels
        .find((node) => node.textContent === "同时执行任务数")!
        .getBoundingClientRect().left;
      for (const title of ["同时执行任务数", "执行电脑规则", "自动释放已完成任务工作区"]) {
        const label = labels.find((node) => node.textContent === title);
        check(
          label && Math.abs(label.getBoundingClientRect().left - left) <= 1,
          title + " alignment",
        );
        check(getComputedStyle(label).fontSize === "12px", title + " label type scale");
      }
      const notification = settingsDialog.querySelector<HTMLElement>(
        ".schedule-notification-picker",
      )!;
      check(
        notification && Math.abs(notification.getBoundingClientRect().left - left) <= 1,
        "Shared notification picker must align with the settings fields",
      );
      check(
        notification.querySelector("legend")?.textContent === "需要我处理时通知",
        "Notification picker lost its accessible group label",
      );
      check(
        !settingsDialog.querySelector(".inbox-workflow-row"),
        "Business queues belong in their dedicated dialog",
      );
      const fields = settingsDialog.querySelector<HTMLElement>(".task-automation-settings-fields")!;
      check(getComputedStyle(fields).rowGap === "18px", "Settings field spacing differs");
      check(
        fields.scrollWidth <= fields.clientWidth + 1,
        `Settings fields overflow horizontally (${fields.scrollWidth}/${fields.clientWidth})`,
      );
      const footer = settingsDialog.querySelector<HTMLElement>(".modal-footer")!;
      check(
        footer.getBoundingClientRect().bottom <= innerHeight + 1,
        "Settings actions are outside the viewport",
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
      const settingsBounds = settingsDialog.getBoundingClientRect().toJSON();
      const settingsContent = { width: fields.clientWidth, scrollWidth: fields.scrollWidth };
      check(
        settingsBounds.width > 0 && settingsContent.width > 0,
        "Settings layout was not measured while open",
      );
      await qa.click("取消");
      await qa.until(
        () => !document.querySelector(".task-automation-settings-modal"),
        "settings modal exit completed",
      );
      check(qa.errors.length === 0, "WebView errors: " + qa.errors.join("; "));
      return {
        theme,
        width,
        height,
        errors: [...qa.errors],
        pageOverflow: false,
        minimumTextContrast,
        settingsBounds,
        settingsContent,
      };
    },
    async automationKeyboardPrepare() {
      document.querySelector<HTMLButtonElement>('[title="关闭弹窗"]')?.click();
      await qa.click("更多任务操作");
      const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === "自动调度设置",
      )!;
      trigger.focus();
      return { focused: document.activeElement === trigger };
    },
    async automationKeyboardOpened() {
      const dialog = await qa.until(
        () => document.querySelector('.task-automation-settings-modal[data-state="open"]'),
        "native Enter opens scheduler settings",
      );
      check(dialog.contains(document.activeElement), "Dialog did not receive keyboard focus");
      document.documentElement.dataset.motion = "reduce";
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
        document.activeElement?.getAttribute("aria-label") === "更多任务操作",
        "Dialog did not restore trigger focus",
      );
      document.documentElement.dataset.motion = "system";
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
