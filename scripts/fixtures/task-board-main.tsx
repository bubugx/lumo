// Mounted only by verify-task-board-ui.mjs. All task operations use production
// services and native commands; only the external agent is a controlled peer.
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { TaskInboxPage, TaskInboxPanel } from "../../apps/desktop/src/components/TaskInbox";
import { Conversation } from "../../apps/desktop/src/components/Conversation";
import { ActivityFloat } from "../../apps/desktop/src/components/ActivityFloat";
import { SessionTaskDialog } from "../../apps/desktop/src/components/ConversationTask";
import { taskAutomationChecks } from "./task-automation-checks";
import { taskColumnChecks } from "./task-column-checks";
import { taskFileActionsChecks } from "./task-file-actions-checks";
import { taskSummaryChecks } from "./task-summary-checks";
import { call } from "../../apps/desktop/src/lib/bridge";
import { initial } from "../../apps/desktop/src/lib/hub-defaults";
import { useHub } from "../../apps/desktop/src/lib/store";
import {
  initTaskInbox,
  taskInbox,
  refreshTaskInbox,
  useTaskInbox,
} from "../../apps/desktop/src/lib/task-inbox";
import { taskInboxNeedsAttention } from "../../apps/desktop/src/lib/task-inbox-attention";
import { initializeTheme, useTheme } from "../../apps/desktop/src/lib/theme";
import { useExecutionFloat } from "../../apps/desktop/src/lib/execution-float-state";
import { useToolDock } from "../../apps/desktop/src/lib/tool-dock";
import { refreshSessionDeliveries } from "../../apps/desktop/src/lib/session-deliveries";
import type { Plugin } from "../../apps/desktop/src/lib/types";
import { taskInboxStage } from "../../packages/protocol/task-inbox";
import type { TaskInboxDraft, TaskInboxItem } from "../../packages/protocol/task-inbox";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../packages/ui/style.less";

function TaskConnectionWorkbench() {
  const page = useHub((s) => s.page);
  const taskTab = useToolDock((s) =>
    s.tabs.find((tab) => tab.id === s.activeId && tab.kind === "task"),
  );
  return (
    <>
      <div style={{ height: "100vh", display: "flex", width: "100%" }}>
        {page === "workbench" ? (
          <>
            <div className="workbench" style={{ flex: 1, minWidth: 0 }}>
              <Conversation />
              <ActivityFloat />
            </div>
            {taskTab?.taskId && (
              <div style={{ width: 510, display: "flex" }}>
                <TaskInboxPanel
                  taskId={taskTab.taskId}
                  sessionId={taskTab.sessionId}
                  visible
                  onClose={() => useToolDock.getState().close(taskTab.id)}
                />
              </div>
            )}
          </>
        ) : (
          <TaskInboxPage />
        )}
      </div>
      <SessionTaskDialog />
    </>
  );
}

declare const __TASK_BOARD_QA_ENDPOINT__: string;
const endpoint = __TASK_BOARD_QA_ENDPOINT__;
const post = (path: string, value: unknown) =>
  fetch(endpoint + path, { method: "POST", body: JSON.stringify(value) });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
const errors: string[] = [];
window.addEventListener("error", (event) => errors.push(event.message));
window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));
const visible = (element: Element) =>
  !element.closest(':is(.popover-content, .menu-content, .select-content)[data-state="closed"]') &&
  (!!(element as HTMLElement).offsetParent || element.getClientRects().length > 0);
const until = async <T,>(
  fn: () => T | Promise<T>,
  label: string,
  timeout = 30000,
): Promise<NonNullable<T>> => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result as NonNullable<T>;
    await sleep(60);
  }
  throw Error("等待超时：" + label + "\n" + document.body.innerText.slice(-10000));
};
const named = (name: string, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLButtonElement>("button, [role=menuitem]")].find(
    (button) =>
      visible(button) &&
      (button.getAttribute("aria-label") === name || button.textContent?.trim() === name),
  );
const click = async (name: string, root: ParentNode = document) => {
  if (
    root === document &&
    ["自动调度设置", "创建任务队列", "管理任务队列"].includes(name) &&
    !named(name)
  ) {
    await click("更多任务操作");
  }
  const button = await until(() => {
    const found = named(name, root);
    return found && !found.disabled ? found : undefined;
  }, "button " + name);
  button.focus();
  if (button.getAttribute("aria-haspopup") === "menu" || button.getAttribute("role") === "menuitem")
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  else button.click();
  await sleep(100);
};
const field = (name: string) =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label=${JSON.stringify(name)}]`,
  );
const fill = async (target: string | HTMLInputElement | HTMLTextAreaElement, text: string) => {
  const element =
    typeof target === "string" ? await until(() => field(target), "field " + target) : target;
  if (element.isContentEditable) {
    const editor = (
      element as unknown as {
        editor: { commands: { setContent: (value: string, options: object) => void } };
      }
    ).editor;
    editor.commands.setContent(text, { contentType: "markdown" });
    await sleep(70);
    return;
  }
  const prototype =
    element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, text);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(70);
};
const close = async () => {
  if (named("关闭任务详情")) await click("关闭任务详情");
};
const card = (id: string) =>
  document.querySelector<HTMLElement>(`[data-task-id=${JSON.stringify(id)}]`);
const column = (stage: string) =>
  document.querySelector<HTMLElement>(`[data-board-column=${JSON.stringify(stage)}]`);
const all = async () => (await taskInbox.listAll()).items;
const item = (id: string) => taskInbox.get(id);
const stage = async (id: string, target: string) =>
  until(
    async () => {
      const result = await item(id);
      return taskInboxStage(result) === target ? result : undefined;
    },
    "task " + id + " in " + target,
  );
const draft = (
  title: string,
  instruction = "BOARD_QUICK",
  workspaceId = "project-a",
): TaskInboxDraft => ({
  title,
  instruction,
  workspaceId,
  note: "",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  parameters: {},
});
const create = (title: string, instruction = "BOARD_QUICK", workspaceId = "project-a") =>
  taskInbox.create(draft(title, instruction, workspaceId), "auto");
const start = async (entry: TaskInboxItem) =>
  taskInbox.start(entry, draft(entry.title, entry.instruction, entry.workspaceId));
const open = async (entry: TaskInboxItem) => {
  await close();
  const target = await until(() => card(entry.id), "task card " + entry.id);
  await click("查看任务：" + entry.title, target);
};
const ids: Record<string, string> = {};
const tab = async (name: string) => {
  const element = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('.inbox-detail-tabs button, [role="tab"]')].find(
        (node) => visible(node) && node.textContent?.trim() === name,
      ),
    "tab " + name,
  );
  element.click();
  await sleep(100);
};
const sessionCount = () => useHub.getState().sessions.length;
const conversationReview = () =>
  document.querySelector(".inbox-task-conversation:not([hidden]) .conversation-task-review");
const supplementReview = async (note: string) => {
  const review = await until(conversationReview, "conversation completion card");
  await click("补充说明", review);
  await fill(
    await until(
      () => review.querySelector<HTMLInputElement>('input[aria-label="补充说明"]'),
      "conversation supplement field",
    ),
    note,
  );
  await click("提交并继续", review);
};
const stillInTaskPage = () =>
  check(
    useHub.getState().page === "inbox" && !!document.querySelector(".task-inbox-page"),
    "Task operation navigated away from task board",
  );
const capture = async (name: string) => {
  const activation = await post("/activate", {});
  check(activation.ok, "Could not activate isolated QA window");
  await sleep(400);
  const overlays = [
    ...document.querySelectorAll<HTMLElement>(
      ".modal, .modal-shade, .popover-content, .select-content, .menu-content",
    ),
  ];
  if (name.startsWith("automation-settings-") || name.startsWith("automation-board-")) {
    check(!overlays.some((node) => node.dataset.state === "closed"), "Closed overlay did not exit");
    for (const node of overlays.filter((node) => node.classList.contains("modal")))
      check(getComputedStyle(node).opacity === "1", "Modal drawing did not settle");
  }
  const result = await (
    await post("/capture/" + name, {
      html:
        document.querySelector('.modal[data-state="open"]')?.outerHTML ||
        document.querySelector('[role="dialog"][data-state="open"]')?.outerHTML ||
        document.querySelector(".task-inbox-page")?.outerHTML,
      theme: document.documentElement.dataset.theme,
      width: innerWidth,
      height: innerHeight,
      rootAttributes: [...document.documentElement.attributes].map((attribute) => [
        attribute.name,
        attribute.value,
      ]),
      visibility: document.visibilityState,
      overlays: overlays.map((node) => {
        const style = getComputedStyle(node);
        return {
          className: node.className,
          state: node.dataset.state,
          opacity: style.opacity,
          background: style.backgroundColor,
          color: style.color,
          animation: style.animationName,
          playState: style.animationPlayState,
          inert: !!node.closest("[inert]"),
          animations: node.getAnimations().map((animation) => ({
            playState: animation.playState,
            currentTime: animation.currentTime,
          })),
        };
      }),
    })
  ).json();
  check(result.path || result.skipped, "Could not capture native task board: " + result.error);
};

async function seed() {
  check((await all()).length === 0, "QA instance was not empty before seeding");
  const clarify = await taskInbox.create(
    draft("需要确认验收范围", "BOARD_QUICK", "project-pending"),
    "clarify",
    undefined,
    undefined,
    "请补充本次验收范围",
  );
  const a = await create("排序任务甲");
  const b = await create("排序任务乙");
  const pending = await create("尚未发起的项目任务", "BOARD_QUICK", "project-pending");
  const manual = await taskInbox.create(
    draft("手工登记交付", "不执行模型", "project-pending"),
    "review",
    undefined,
    "用户已提供离线交付文档",
  );
  const first = await start(await create("已发起项目甲"));
  await stage(first.id, "review");
  const second = await start(await create("已发起项目乙", "BOARD_QUICK", "project-b"));
  await stage(second.id, "review");
  const completed = await taskInbox.review(await item(second.id), "approve", "初始夹具已验收");
  Object.assign(ids, {
    clarify: clarify.id,
    a: a.id,
    b: b.id,
    pending: pending.id,
    manual: manual.id,
    first: first.id,
    second: second.id,
  });
  await refreshTaskInbox();
  await until(() => card(a.id) && card(first.id), "seed cards");
  check(
    completed.sessionId && completed.runId,
    "Seed execution lost its real session/run association",
  );
  return { taskCount: (await all()).length, sessions: sessionCount(), ids };
}

async function layout() {
  await close();
  const heading = await until(
    () => document.querySelector<HTMLElement>(".inbox-workbench-header"),
    "workbench header",
  );
  check(Math.abs(heading.getBoundingClientRect().height - 49) <= 1, "Header must be 49px high");
  const scroll = document.querySelector<HTMLElement>(".inbox-board-scroll")!;
  check(
    scroll && scroll.scrollWidth > scroll.clientWidth + 20,
    "Wide board must scroll horizontally inside its own viewport",
  );
  const columns = [...document.querySelectorAll<HTMLElement>("[data-board-column]")];
  check(columns.length === 5, "Default board must show all five lifecycle columns");
  check(
    columns.every((entry) => entry.getBoundingClientRect().width >= 271.5),
    "Board columns shrank below 272px",
  );
  const groups = document.querySelector<HTMLElement>(".inbox-project-groups")!;
  check(
    groups && groups.innerText.includes("验收项目甲") && groups.innerText.includes("验收项目乙"),
    "Started project groups are missing",
  );
  check(
    !groups.innerText.includes("尚未执行的项目") && !groups.innerText.includes("空项目"),
    "Project sidebar includes an unstarted-only or empty project",
  );
  check(
    !groups.innerText.includes("手工登记交付") && !groups.innerText.includes("尚未发起的项目任务"),
    "Project groups include proposals without a real execution",
  );
  const before = scroll.scrollLeft;
  scroll.scrollLeft = scroll.scrollWidth;
  await sleep(100);
  check(scroll.scrollLeft > before, "Board horizontal scrolling did not move");
  scroll.scrollLeft = 0;
  check(
    document.documentElement.scrollWidth <= innerWidth + 1,
    "Board overflow escaped to document",
  );
  check(!heading.querySelector(".inbox-header-scope"), "Header repeats the current all-task view");
  await click("任务动态");
  const activity = await until(
    () => document.querySelector<HTMLElement>(".inbox-activity-popover"),
    "recent task activity",
  );
  const rows = [...activity.querySelectorAll<HTMLButtonElement>("button")];
  check(rows.length > 0, "Activity list has no real task rows");
  for (const row of rows) {
    const title = row.querySelector<HTMLElement>("span")!;
    const meta = row.querySelector<HTMLElement>("small")!;
    check(
      getComputedStyle(row).alignItems === "flex-start" &&
        getComputedStyle(row).textAlign === "left",
      "Activity row is centered instead of left aligned",
    );
    check(
      Math.abs(title.getBoundingClientRect().left - meta.getBoundingClientRect().left) < 1,
      "Activity title and metadata do not share a left edge",
    );
    check(row.getBoundingClientRect().height < 70, "Activity row lost compact list density");
  }
  await capture("task-activity-alignment");
  await click("任务动态");
  await until(() => !document.querySelector(".inbox-activity-popover"), "activity popover closed");
  await capture("board-light");
  document.documentElement.dataset.theme = "dark";
  await capture("board-dark");
  document.documentElement.dataset.theme = "light";
  await getCurrentWindow().setSize(new LogicalSize(1100, 760));
  await until(() => innerWidth <= 1100, "1100px native window");
  check(
    [...document.querySelectorAll<HTMLElement>("[data-board-column]")].every(
      (entry) => entry.getBoundingClientRect().width >= 271.5,
    ),
    "Columns shrank at 1100px",
  );
  check(
    document.documentElement.scrollWidth <= innerWidth + 1,
    "Narrow board overflow escaped to document",
  );
  await capture("board-1100");
  await getCurrentWindow().setSize(new LogicalSize(1440, 940));
  await until(() => innerWidth >= 1400, "restore native window");
  return {
    header: heading.getBoundingClientRect().height,
    columns: columns.map((entry) => entry.getBoundingClientRect().width),
    boardWidth: scroll.clientWidth,
    contentWidth: scroll.scrollWidth,
  };
}

async function creation() {
  const clarification = await item(ids.clarify);
  const sessionsBeforeClarification = sessionCount();
  await open(clarification);
  await fill("任务说明", "BOARD_QUICK：已确认只验证隔离项目。");
  await click("保存任务");
  await until(
    async () => (await item(clarification.id)).revision > clarification.revision,
    "clarification saved",
  );
  check(
    taskInboxStage(await item(clarification.id)) === "clarify",
    "Saving must preserve the clarification decision",
  );
  await click("确认待执行");
  const clarified = await stage(clarification.id, "ready");
  check(
    !clarified.clarificationRequired &&
      !clarified.sessionId &&
      sessionCount() === sessionsBeforeClarification,
    "Saving clarification must make a task ready without executing it",
  );
  await close();
  const labels = {
    clarify: "待澄清",
    ready: "待执行",
    running: "执行中",
    review: "待审核",
    done: "已完成",
  };
  const created = [];
  for (const [target, label] of Object.entries(labels)) {
    await close();
    const sessions = sessionCount();
    await click("在" + label + "新建任务");
    const title = "列内新增" + label;
    await fill("任务名称", title);
    await fill("任务说明", "BOARD_QUICK 列内新增真实状态验收");
    if (target === "review" || target === "done")
      await fill("交付依据", "离线交付文档：用户手工登记，无自动执行。");
    await click("创建任务");
    const entry = await until(
      async () => (await all()).find((entry) => entry.title === title),
      "created " + title,
    );
    ids["created-" + target] = entry.id;
    if (target === "running") {
      const result = await stage(entry.id, "review");
      check(
        result.state === "started" &&
          result.sessionId &&
          result.runId &&
          result.executionLinked !== false,
        "Running-column creation must start a real execution",
      );
      check(
        sessionCount() > sessions,
        "Running-column creation did not create a real conversation",
      );
    } else {
      check(
        taskInboxStage(entry) === target,
        "Column creation ignored its preset stage: " + target,
      );
      check(
        !entry.sessionId && !entry.runId && sessionCount() === sessions,
        "Manual creation fabricated a session or run: " + target,
      );
      if (target === "review" || target === "done") {
        check(
          entry.source.kind === "manual" && !!entry.recordedEvidence,
          "Manual review/done requires explicit evidence",
        );
        check(entry.recordedStage === target, "Manual recorded stage was not persisted");
        await until(
          () =>
            document
              .querySelector(".inbox-detail-document")
              ?.textContent?.includes(entry.recordedEvidence!),
          "offline delivery evidence in task details",
        );
        if (target === "review") {
          await click("确认完成", document.querySelector(".inbox-detail-document")!);
          const completed = await stage(entry.id, "done");
          check(!completed.sessionId, "Confirming a recorded result created an execution session");
        }
      }
    }
    created.push({ id: entry.id, stage: target });
  }
  await close();
  const before = (await all()).length;
  await click("在待审核新建任务");
  await fill("任务名称", "不能没有依据的交付");
  await fill("任务说明", "手工登记");
  const missingEvidenceSubmit = named("创建任务");
  check(
    missingEvidenceSubmit?.disabled,
    "Manual review creation must block an empty delivery evidence",
  );
  check((await all()).length === before, "Manual review creation accepted empty delivery evidence");
  await click("取消");
  check((await all()).length === before, "Cancelling creation left a task record");
  return { created };
}

async function dragCard(id: string, destination: Element) {
  const source = await until(() => card(id), "draggable " + id);
  destination.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  const target = await until(
    () => {
      const to = destination.getBoundingClientRect();
      const clientX = to.x + to.width / 2;
      const clientY = to.y + Math.min(60, to.height / 2);
      const hit = document.elementFromPoint(clientX, clientY);
      return hit && destination.contains(hit) ? { clientX, clientY } : undefined;
    },
    "visible drop target " + destination.getAttribute("data-board-column"),
  );
  const from = source.getBoundingClientRect();
  const start = { clientX: from.x + 30, clientY: from.y + 20 };
  source.dispatchEvent(
    new PointerEvent("pointerdown", {
      ...start,
      bubbles: true,
      pointerId: 1,
      button: 0,
      isPrimary: true,
    }),
  );
  const nativeCapture = source.setPointerCapture;
  // Synthetic pointers cannot establish browser capture; real input is checked
  // separately by the native mouse QA path below.
  source.setPointerCapture = () => {};
  try {
    document.dispatchEvent(
      new PointerEvent("pointermove", {
        ...target,
        bubbles: true,
        pointerId: 1,
      }),
    );
    await sleep(50);
    document.dispatchEvent(
      new PointerEvent("pointerup", {
        ...target,
        bubbles: true,
        pointerId: 1,
      }),
    );
  } finally {
    source.setPointerCapture = nativeCapture;
  }
  await sleep(200);
}

async function drag() {
  await close();
  const a = await item(ids.a);
  const b = await item(ids.b);
  await dragCard(b.id, await until(() => card(a.id), "reorder target"));
  await until(async () => {
    const list = (await all())
      .filter((entry) => taskInboxStage(entry) === "ready")
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    return (
      list.findIndex((entry) => entry.id === b.id) < list.findIndex((entry) => entry.id === a.id)
    );
  }, "native reorder");
  await dragCard(a.id, column("running")!);
  const real = await stage(a.id, "review");
  check(
    real.state === "started" && real.sessionId && real.runId,
    "Valid ready-to-running drop did not create a real execution",
  );
  const manualReview = await create("拖动登记待审核");
  const sessions = sessionCount();
  for (const [entry, target] of [
    [b, "done"],
    [manualReview, "review"],
  ] as const) {
    const before = await item(entry.id);
    await dragCard(entry.id, column(target)!);
    const recorded = await stage(entry.id, target);
    check(
      recorded.recordedStage === target &&
        recorded.revision > before.revision &&
        !recorded.sessionId &&
        !recorded.runId &&
        recorded.reviews?.some((review) => review.verdict === "record" && !review.runId) &&
        sessionCount() === sessions,
      `Manual drop to ${target} must persist a record without creating any execution`,
    );
  }
  const order = (await all()).map((entry) => ({
    id: entry.id,
    stage: taskInboxStage(entry),
    order: entry.order,
  }));
  return { startedId: real.id, sessionId: real.sessionId, order };
}

async function executeConversation(mode: "APPROVAL" | "QUESTION" | "HOLD") {
  const entry = await start(await create("会话内验证" + mode, "BOARD_" + mode));
  await until(async () => {
    const next = await item(entry.id);
    return taskInboxStage(next) === "running" && (mode === "HOLD" || next.executionWaiting);
  }, "live task " + mode);
  await refreshTaskInbox();
  await until(() => card(entry.id), "live card " + mode);
  await open(await item(entry.id));
  await tab("执行会话");
  await until(() => document.querySelector(".conversation"), "production Conversation embedded");
  const beforeSession = useHub.getState().activeSession;
  if (mode === "APPROVAL") {
    await until(
      () => document.querySelector('[aria-label="操作审批"]'),
      "production approval card",
    );
    await capture("task-conversation-approval");
    await click("允许此次操作");
    await until(
      () => document.body.innerText.includes("BOARD_APPROVAL_ACCEPTED"),
      "approval response transcript",
    );
  } else if (mode === "QUESTION") {
    await until(
      () => document.querySelector('[aria-label="Agent 需要你的回答"]'),
      "production question card",
    );
    const choice = [...document.querySelectorAll<HTMLButtonElement>(".answer-choice")].find(
      (node) => node.textContent?.includes("仅当前项目"),
    );
    check(choice, "Controlled question choice not rendered");
    choice!.click();
    await click("提交回答");
    await until(
      () => document.body.innerText.includes("BOARD_QUESTION_ANSWER:仅当前项目"),
      "question answer transcript",
    );
  } else {
    const editor = await until(
      () => document.querySelector<HTMLElement>(".conversation .tiptap"),
      "production conversation composer",
    );
    editor.focus();
    document.execCommand("insertText", false, "BOARD_RELEASE：保留原任务上下文并补充验收");
    await click("加入等待队列");
    await until(() => document.querySelector(".queued-message"), "task-local queued follow-up");
    await click("立即发送");
    await until(
      () => document.body.innerText.includes("BOARD_RESULT_QUICK"),
      "queued guidance delivered through the task's conversation",
    );
  }
  const finished = await stage(entry.id, "review");
  check(
    finished.sessionId === entry.sessionId && (mode === "HOLD" || finished.runId === entry.runId),
    "Conversation interaction replaced the task session or approval run",
  );
  check(
    useHub.getState().activeSession === beforeSession,
    "Embedded conversation changed global active session",
  );
  stillInTaskPage();
  ids[mode.toLowerCase()] = entry.id;
  await close();
  return { id: entry.id, sessionId: finished.sessionId, runId: finished.runId };
}

async function conversation() {
  const unrelated = useHub.getState().newSession("single", "project-a");
  check(unrelated, "Could not create unrelated active conversation");
  useHub
    .getState()
    .update({ activeSession: unrelated.id, activeWorkspace: "project-a", page: "inbox" });
  const unrelatedBefore = unrelated.messages.length;
  const results = [];
  for (const mode of ["APPROVAL", "QUESTION", "HOLD"] as const)
    results.push(await executeConversation(mode));
  const stopping = await start(await create("会话内停止只影响原任务", "BOARD_HOLD"));
  await stage(stopping.id, "running");
  await refreshTaskInbox();
  await open(await item(stopping.id));
  await tab("执行会话");
  await click("停止任务");
  await stage(stopping.id, "ready");
  check(
    useHub.getState().activeSession === unrelated.id,
    "Task stop changed unrelated active conversation",
  );
  check(
    useHub.getState().sessions.find((entry) => entry.id === unrelated.id)?.messages.length ===
      unrelatedBefore,
    "Embedded task actions wrote into unrelated active conversation",
  );
  stillInTaskPage();
  ids.stopped = stopping.id;
  await close();
  return { results, unrelatedSessionId: unrelated.id, stoppedSessionId: stopping.sessionId };
}

async function review() {
  const entry = await start(await create("返工审核闭环", "BOARD_REVIEW"));
  await stage(entry.id, "review");
  await refreshTaskInbox();
  await open(await item(entry.id));
  await until(conversationReview, "completed task opens its existing execution conversation");
  check(!named("交付与审核"), "Task details still show the redundant delivery tab");
  const link = await until(
    () =>
      [...document.querySelectorAll<HTMLAnchorElement>(".inbox-task-conversation a")].find(
        (node) => node.textContent === "查看隔离交付文档",
      ),
    "conversation artifact markdown link",
  );
  const globalSession = useHub.getState().activeSession;
  link.click();
  const preview = await until(
    () => document.querySelector<HTMLElement>(".task-inbox-artifact-modal"),
    "task-local artifact preview",
  );
  await until(() => preview.innerText.includes("Task board QA delivery"), "artifact file content");
  check(
    useHub.getState().activeSession === globalSession,
    "Artifact preview changed global active session",
  );
  stillInTaskPage();
  await capture("task-review-artifact");
  await click("返回任务", preview);
  await capture("task-review");
  await supplementReview("BOARD_QUICK：补充隔离项目的验收结果。");
  const next = await until(async () => {
    const result = await item(entry.id);
    return result.runId !== entry.runId ? result : undefined;
  }, "new rework run");
  check(next.sessionId === entry.sessionId, "Rework created a different conversation");
  check(
    next.reviews?.some(
      (review) =>
        review.verdict === "rework" &&
        review.runId === entry.runId &&
        review.note.includes("补充隔离项目"),
    ),
    "Rework note not retained against original run",
  );
  await stage(entry.id, "review");
  await click("确认完成", await until(conversationReview, "new round completion card"));
  const approved = await stage(entry.id, "done");
  check(
    approved.reviews?.some((review) => review.verdict === "accept" && review.runId === next.runId),
    "Acceptance not bound to current run",
  );
  stillInTaskPage();
  ids.reviewLoop = entry.id;
  await close();
  return {
    id: entry.id,
    sessionId: approved.sessionId,
    previousRun: entry.runId,
    latestRun: approved.runId,
    reviews: approved.reviews,
  };
}

async function remove() {
  const one = await create("批量删除测试甲");
  const two = await create("批量删除测试乙");
  const running = await start(await create("批量删除执行中任务", "BOARD_HOLD"));
  await stage(running.id, "running");
  await until(
    () =>
      useHub
        .getState()
        .sessions.find((entry) => entry.id === running.sessionId)
        ?.messages.some((message) =>
          message.blocks.some((block) => block.text?.includes("BOARD_STREAM_HOLD")),
        ),
    "executor actually streaming before bulk deletion",
  );
  await refreshTaskInbox();
  await click("更多任务操作");
  await click("批量管理");
  const select = async (entry: TaskInboxItem) => {
    const input = await until(
      () =>
        document.querySelector<HTMLInputElement>(
          `input[aria-label=${JSON.stringify("选择任务：" + entry.title)}]`,
        ),
      "select task " + entry.title,
    );
    if (!input.checked) input.click();
  };
  await select(one);
  await select(two);
  await select(running);
  await click("永久删除所选");
  await until(async () => {
    const list = await all();
    return !list.some((entry) => [one.id, two.id, running.id].includes(entry.id));
  }, "permanent native deletion");
  for (const id of [one.id, two.id, running.id]) {
    let missing = false;
    try {
      await item(id);
    } catch {
      missing = true;
    }
    check(missing, "Deleted task remains retrievable: " + id);
  }
  await until(
    () =>
      useHub.getState().sessions.find((session) => session.id === running.sessionId)?.archivedAt,
    "deleted task session archived",
  );
  ids.deletedOne = one.id;
  ids.deletedTwo = two.id;
  ids.deletedRunning = running.id;
  await click("完成", document.querySelector(".inbox-batch-bar")!);
  return { removed: [one.id, two.id, running.id], stoppedSession: running.sessionId };
}

async function regressions() {
  await close();
  const colors = [...document.querySelectorAll<HTMLElement>(".inbox-column-heading > small")].map(
    (node) => getComputedStyle(node).color,
  );
  check(new Set(colors).size === 5, "Each task stage must have its own badge color");
  const entry = await item(ids.first);
  await open(entry);
  await tab("执行会话");
  const conversation = await until(
    () => document.querySelector(".inbox-task-conversation .conversation"),
    "kept conversation",
  );
  const detail = document.querySelector<HTMLElement>(".inbox-task-detail")!;
  const width = detail.getBoundingClientRect().width;
  for (const label of ["任务", "任务记录", "关联资源", "执行会话"]) {
    const started = performance.now();
    await tab(label);
    check(Math.abs(detail.getBoundingClientRect().width - width) < 1, "Tab changed detail width");
    check(
      document.querySelector(".inbox-task-conversation .conversation") === conversation,
      "Tab remounted the conversation",
    );
    check(performance.now() - started < 1000, "Tab switch stalled");
  }
  check(
    conversation.getBoundingClientRect().height > 100,
    "Conversation became blank after reactivation",
  );
  const separator = document.querySelector<HTMLElement>('[aria-label="调整任务详情宽度"]')!;
  check(separator, "Task detail resize handle missing");
  check(
    getComputedStyle(separator).borderLeftWidth === "0px",
    "Resize hit area adds a duplicate border",
  );
  const boardScroll = document.querySelector<HTMLElement>(".inbox-board-scroll")!;
  const columnList = boardScroll.querySelector<HTMLElement>(".inbox-column-items")!;
  check(
    getComputedStyle(boardScroll).overflowY === "hidden" &&
      getComputedStyle(columnList).overflowY === "auto",
    "Task columns should own vertical scrolling while the board scrolls horizontally",
  );
  separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  await sleep(100);
  check(detail.getBoundingClientRect().width > width, "Task detail resize did not grow");
  await close();
  const md = await taskInbox.submit(
    draft(
      "Markdown 与流程图验收",
      "## 标题\n\n- **任务依据**\n\n```mermaid\nflowchart TB\nA[开始] --> B[验证]\n```",
    ),
  );
  await until(() => card(md.id), "markdown task card");
  await open(md);
  await tab("任务记录");
  await until(
    () => document.querySelector(".task-timeline-origin details[open] .markdown h2"),
    "source Markdown heading",
  );
  await until(
    () => document.querySelector('.task-timeline [aria-label="Mermaid 流程图"] svg'),
    "inline Mermaid SVG",
  );
  const node = document.querySelector<SVGRectElement>(
    '.task-timeline [aria-label="Mermaid 流程图"] .node rect',
  )!;
  check(
    getComputedStyle(node).fill === "rgb(250, 250, 250)" && getComputedStyle(node).rx === "8px",
    "Mermaid styles were blocked or node labels are unreadable",
  );
  const previousTheme = document.documentElement.getAttribute("data-theme");
  document.documentElement.setAttribute("data-theme", "dark");
  await new Promise(requestAnimationFrame);
  check(getComputedStyle(node).fill === "rgb(32, 32, 32)", "Diagram did not follow the dark theme");
  if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", previousTheme);
  await capture("task-repair-markdown");
  await close();
  await click("在待执行新建任务");
  await until(() => document.querySelector('[role="dialog"]'), "create modal");
  const modal = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const centers: number[] = [];
  for (let n = 0; n < 12; n++) {
    await new Promise(requestAnimationFrame);
    const box = modal.getBoundingClientRect();
    centers.push(box.top + box.height / 2);
  }
  check(Math.max(...centers) - Math.min(...centers) < 4, "Modal jumped during opening");
  await click("选择模型", modal);
  const native = await until(
    () =>
      [...document.querySelectorAll<HTMLButtonElement>('.model-options [role="option"]')].find(
        (node) => node.textContent?.trim() === "Codex 默认模型",
      ),
    "concrete native model catalog",
  );
  native.click();
  await fill("任务名称", "指定模型验收");
  await fill("任务说明", "BOARD_QUICK");
  await click("创建任务");
  const chosen = await until(
    async () => (await all()).find((task) => task.title === "指定模型验收"),
    "model task persisted",
  );
  check(chosen.nativeModel === "board-fixture", "Task did not persist concrete model");
  await close();
  return {
    badgeColors: colors,
    width,
    resizedWidth: width + 16,
    retainedConversation: true,
    markdown: true,
    mermaid: true,
    modalCenters: centers,
    nativeModel: chosen.nativeModel,
  };
}

async function continuous(args: { command: string; peer: string; log: string }) {
  const hub = useHub.getState();
  const base = hub.agents[0];
  const agents = ["cursor", "codebuddy"].map((id) => ({
    ...base,
    id,
    name: id,
    protocol: "acp" as const,
    command: args.command,
    args: [args.peer],
    env: { LUMO_QA_CONTINUOUS_LOG: args.log },
  }));
  hub.update({
    agents: [
      ...hub.agents.filter((agent) => !["cursor", "codebuddy"].includes(agent.id)),
      ...agents,
    ],
    detections: [
      ...hub.detections.filter((detection) => !["cursor", "codebuddy"].includes(detection.id)),
      ...agents.map((agent) => ({ id: agent.id, installed: true })),
    ],
  });
  const results = [];
  for (const [agentId, kind] of [
    ["cursor", "goal"],
    ["codebuddy", "goal"],
    ["codebuddy", "loop"],
  ] as const) {
    const session = useHub.getState().newSession("single", "project-a", { activate: false })!;
    useHub.getState().update({
      sessions: useHub
        .getState()
        .sessions.map((s) =>
          s.id === session.id ? { ...s, agentId, name: "持续执行验收", renamed: true } : s,
        ),
    });
    check(
      useHub.getState().agents.find((agent) => agent.id === agentId)?.command === args.command,
      "Continuous QA must use the controlled fixture",
    );
    const objective = `ACP_${kind.toUpperCase()}_${session.id}`;
    await useHub
      .getState()
      .send(kind === "goal" ? objective + " /goal" : `/loop 10s ${objective}`, [], {
        sessionId: session.id,
      });
    const done = await until(
      () => {
        const current = useHub.getState().sessions.find((s) => s.id === session.id)!;
        const turns = current.messages.filter((m) => m.role === "assistant");
        return turns.length >= 2 &&
          turns.every((m) => m.status === "completed") &&
          (kind === "loop" || !current.execution)
          ? current
          : undefined;
      },
      `${agentId} ${kind} host continuation`,
      45000,
    );
    if (kind === "loop") await useHub.getState().controlExecution(session.id, "pause");
    check(done.messages[0].executionKind === kind, "User message lost execution tag");
    check(
      !done.messages[0].blocks[0].text.includes("/goal") &&
        !done.messages[0].blocks[0].text.includes("/loop"),
      "Command leaked into visible user text",
    );
    results.push({
      agentId,
      kind,
      turns: done.messages.filter((m) => m.role === "assistant").length,
    });
  }
  return results;
}

async function integration() {
  await close();
  const before = document.querySelector(".inbox-board-scroll")!.getBoundingClientRect();
  await click("接入与测试");
  const dialog = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((node) =>
        node.innerText.includes("接入与测试"),
      ),
    "integration dialog",
  );
  check(
    dialog.querySelectorAll('[role="tab"]').length === 4,
    "Integration dialog must retain all four sources",
  );
  check(
    [...dialog.querySelectorAll('[role="tabpanel"]')].filter(visible).length === 1,
    "Only active integration tab should be exposed",
  );
  await fill("检查计划名称", "任务看板验收保留草稿");
  await fill("检查指令", "只检查隔离项目，不调用付费模型。");
  const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
  tabs[0].focus();
  tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await until(() => dialog.innerText.includes("外部 MCP / HTTP"), "external integration tab");
  tabs[3].click();
  await until(() => dialog.innerText.includes("插件接入"), "plugin integration tab");
  tabs[0].click();
  await until(() => field("检查计划名称"), "schedule tab restored");
  check(
    field("检查计划名称")?.value === "任务看板验收保留草稿",
    "Switching integration tabs lost schedule draft",
  );
  check(field("检查指令")?.value.includes("只检查隔离项目"), "Integration prompt draft was lost");
  dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !document.contains(dialog), "close integration dialog with Escape");
  const after = document.querySelector(".inbox-board-scroll")!.getBoundingClientRect();
  check(
    Math.abs(before.width - after.width) < 1 && Math.abs(before.height - after.height) < 1,
    "Integration dialog changed board geometry",
  );
  return { tabs: 4, draftPreserved: true };
}

async function snapshot() {
  check(errors.length === 0, "WebView errors: " + errors.join("\n"));
  const tasks = (await all()).map((entry) => ({
    id: entry.id,
    stage: taskInboxStage(entry),
    order: entry.order,
    runId: entry.runId,
    reviews: entry.reviews || [],
    resources: entry.resources || [],
  }));
  return { tasks, ids: { ...ids }, errors };
}

async function pluginDelivery() {
  await close();
  const target = await item(ids.reviewLoop);
  const globalSession = useHub.getState().activeSession;
  const plugin: Plugin = {
    id: "qa.task-delivery",
    path: "",
    enabled: true,
    manifest: {
      id: "qa.task-delivery",
      name: "任务成果隔离验收",
      version: "1.0.0",
      apiVersion: 1,
      description: "Controlled QA plugin",
      panel: "panel.html",
      permissions: [
        "requirements.read",
        "requirements.write",
        "session.read",
        "storage",
        "composer.write",
      ],
      contributes: { resourceNavigation: true, tool: { id: "qa-delivery", label: "任务成果" } },
    },
    panelHtml: '<h1 id="title">正在读取任务成果</h1><p id="scope"></p>',
    script: `void(async()=>{const resource=await lumo.invoke('resource.read');const context=await lumo.invoke('context.read');const doc=await lumo.invoke('requirements.get',{id:resource.id});document.querySelector('#title').textContent=resource.title;document.querySelector('#scope').textContent=context.sessionId;await lumo.invoke('storage.set',{key:'qa.task.scope',value:{resource,context,documentTitle:doc.title}});await lumo.invoke('composer.write',{text:'BOARD_PLUGIN：继续核对这份成果',mode:'append'});})()`,
  };
  const hub = useHub.getState();
  hub.update({ plugins: [...hub.plugins.filter((entry) => entry.id !== plugin.id), plugin] });
  await useHub.getState().save();
  const doc = await call<{ id: string }>("plugin_requirements", {
    pluginId: plugin.id,
    action: "create",
    sessionId: target.sessionId,
    args: {
      title: "任务成果原生插件验收",
      text: "实际SQLite中的任务关联文档。",
      commandId: "task-board-plugin-record",
    },
  });
  await refreshSessionDeliveries(target.sessionId!, () =>
    call("session_deliveries", { sessionId: target.sessionId }),
  );
  await open(target);
  await tab("关联资源");
  const button = await until(
    () =>
      [...document.querySelectorAll<HTMLButtonElement>(".session-delivery-card")].find((node) =>
        node.textContent?.includes("任务成果原生插件验收"),
      ),
    "native plugin delivery card",
  );
  button.click();
  const modal = await until(
    () => document.querySelector<HTMLElement>(".task-inbox-delivery-modal"),
    "same-page plugin modal",
  );
  const receipt = await until(async () => {
    const value = await call<any>("plugin_storage", {
      pluginId: plugin.id,
      key: "qa.task.scope",
      write: false,
      value: null,
    });
    return value?.context ? value : undefined;
  }, "real plugin context and resource reads");
  check(
    receipt.context.sessionId === target.sessionId && receipt.resource.id === doc.id,
    "Plugin read another session's resource scope",
  );
  check(
    receipt.documentTitle === "任务成果原生插件验收",
    "Plugin did not read the actual delivery document",
  );
  check(
    useHub.getState().activeSession === globalSession,
    "Task plugin changed global active conversation",
  );
  stillInTaskPage();
  await capture("task-plugin-delivery");
  await click("返回任务", modal);
  await tab("执行会话");
  await until(
    () =>
      document
        .querySelector<HTMLElement>(".inbox-task-conversation .tiptap")
        ?.textContent?.includes("BOARD_PLUGIN"),
    "plugin reference retained in task composer",
  );
  await close();
  return {
    sessionId: target.sessionId,
    pluginId: plugin.id,
    resourceId: doc.id,
    globalSessionUnchanged: true,
  };
}

async function persistence(before: Awaited<ReturnType<typeof snapshot>>) {
  const tasks = await all();
  check(tasks.length === before.tasks.length, "Task count changed across native restart");
  for (const previous of before.tasks) {
    const next = tasks.find((entry) => entry.id === previous.id);
    check(
      next &&
        taskInboxStage(next) === previous.stage &&
        next.order === previous.order &&
        next.runId === previous.runId &&
        JSON.stringify(next.reviews || []) === JSON.stringify(previous.reviews) &&
        JSON.stringify(next.resources || []) === JSON.stringify(previous.resources),
      "Task state/order/reviews changed on restart: " + previous.id,
    );
  }
  check(
    !tasks.some((entry) =>
      [before.ids.deletedOne, before.ids.deletedTwo, before.ids.deletedRunning].includes(entry.id),
    ),
    "Permanently deleted task returned after restart",
  );
  const complete = tasks.find((entry) => entry.id === before.ids.reviewLoop);
  check(complete, "Completed review task disappeared after restart");
  check(
    complete?.reviews?.some((review) => review.verdict === "rework") &&
      complete.reviews.some((review) => review.verdict === "accept"),
    "Review cycle not persisted",
  );
  check(errors.length === 0, "WebView errors after restart: " + errors.join("\n"));
  return { taskCount: tasks.length, reviewLoop: complete.id, errors };
}

const sessionLinkTitle =
  "开发者工具 · 已有跟进会话 · 排查并修复运行环境中安装依赖后打包失败、控制台输出不完整和多次切换窗口时的状态恢复问题";
const sessionLinkTaskTitle =
  "开发者工具问题 · 保留编辑后的任务名称 · 跟进运行环境的依赖安装、打包验证、控制台输出与多次窗口切换下的状态恢复";
const sessionLinkAlternative = "开发者工具 · 可关联的独立会话";

function checkSessionPickerWidth(picker: HTMLElement) {
  const list = picker.querySelector<HTMLElement>(".inbox-session-options")!;
  check(picker.scrollWidth <= picker.clientWidth + 1, "Session picker overflows horizontally");
  check(list.scrollWidth <= list.clientWidth + 1, "Session list overflows horizontally");
}

function checkSessionPickerTruncation(text: HTMLElement | null, fullText: string) {
  check(text?.title === fullText, "Truncated session text did not retain its full tooltip");
  const style = getComputedStyle(text);
  check(
    style.whiteSpace === "nowrap" &&
      style.textOverflow === "ellipsis" &&
      style.overflowX === "hidden" &&
      text.scrollWidth > text.clientWidth,
    "Long session text did not truncate on a single line",
  );
}

async function sessionLinksPrepare() {
  await getCurrentWindow().setSize(new LogicalSize(1440, 940));
  useTheme.getState().set({ mode: "light" });
  const source = useHub.getState().newSession("single", "project-a")!;
  check(source, "Original conversation was not created");
  useHub.getState().renameSession(source.id, sessionLinkTitle);
  void useHub
    .getState()
    .send("BOARD_HOLD：原会话正在跟进开发者工具问题", [], { sessionId: source.id });
  await until(
    () =>
      useHub
        .getState()
        .sessions.find((session) => session.id === source.id)
        ?.messages.some((message) => message.runId && message.status === "thinking"),
    "original conversation is running",
  );
  useHub.getState().update({ page: "inbox" });
  const pending = await create("已有任务 · 关联原会话", "保持当前任务目标并跟进原会话");
  await refreshTaskInbox();
  await open(pending);
  const count = sessionCount();
  await post("/record/start", { name: "existing-session-followup" });
  await fill("任务名称", sessionLinkTaskTitle);
  await click("关联已有会话");
  await fill("搜索可关联会话", "开发者工具");
  const picker = document.querySelector<HTMLElement>(".inbox-session-picker")!;
  const optionLabel = `选择会话：${sessionLinkTitle}`;
  const available = await until(() => named(optionLabel, picker), "available session");
  check(
    !available.disabled && available.getAttribute("aria-pressed") === "false",
    "Initial option state",
  );
  checkSessionPickerWidth(picker);
  checkSessionPickerTruncation(available.querySelector(".inbox-session-title"), sessionLinkTitle);
  await click(optionLabel, picker);
  check(available.getAttribute("aria-pressed") === "true", "Selected session was not marked");
  await capture("session-link-picker-light");
  const confirm = named("关联并跟进")!;
  check(confirm && !confirm.disabled, "Session link confirmation is unavailable");
  confirm.focus();
  return { id: pending.id, sessionId: source.id, sessions: count, source: pending.source };
}

async function sessionLinksVerify(before: {
  id: string;
  sessionId: string;
  sessions: number;
  source: unknown;
}) {
  try {
    const linked = await until(async () => {
      const entry = await item(before.id);
      return entry.sessionId === before.sessionId && entry;
    }, "native keyboard linked the existing task");
    check(linked.title === sessionLinkTaskTitle, "Unsaved task edits were lost when linking");
    check(
      JSON.stringify(linked.source) === JSON.stringify(before.source),
      "Session linking overwrote the original task source",
    );
    check(
      linked.executionLinked && taskInboxStage(linked) === "running",
      "Task did not follow the original active run",
    );
    check(
      sessionCount() === before.sessions,
      "Linking an existing task created a new conversation",
    );
    const firstRun = linked.runId;
    await until(
      () =>
        document.querySelector(".inbox-task-conversation")?.textContent?.includes("原会话正在跟进"),
      "embedded original transcript",
    );
    await capture("session-link-running");
    void useHub.getState().send("BOARD_RELEASE：继续在同一会话交付", [], {
      sessionId: before.sessionId,
      immediate: true,
    });
    const review = await stage(before.id, "review");
    check(review.sessionId === before.sessionId, "Follow-up changed the execution conversation");
    await until(conversationReview, "linked session completion card");
    await capture("session-link-review");
    const reworking = await taskInbox.review(
      review,
      "changes",
      "继续核对原会话上下文。BOARD_QUICK",
    );
    check(reworking.sessionId === before.sessionId, "Rework created a replacement conversation");
    const delivered = await stage(before.id, "review");
    const done = await taskInbox.review(delivered, "approve", "原会话跟进验收通过");
    check(
      taskInboxStage(done) === "done" && done.sessionId === before.sessionId,
      "Acceptance lost the conversation link",
    );
    check(
      sessionCount() === before.sessions,
      "Task continuation duplicated its existing conversation",
    );
    await close();
    const alternative = useHub.getState().newSession("single", "project-a")!;
    useHub.getState().renameSession(alternative.id, sessionLinkAlternative);
    useHub.getState().update({ page: "inbox" });
    const duplicate = await create("避免同一会话重复关联任务", "选择已有会话时明确重复关联原因");
    await refreshTaskInbox();
    await open(duplicate);
    useTheme.getState().set({ mode: "dark" });
    await click("关联已有会话");
    await fill("搜索可关联会话", "开发者工具");
    const picker = document.querySelector<HTMLElement>(".inbox-session-picker")!;
    const occupied = await until(
      () => named(`选择会话：${sessionLinkTitle}`, picker),
      "occupied session",
    );
    check(
      occupied.disabled && occupied.matches(":disabled"),
      "Occupied conversation was not explained and disabled",
    );
    const reason = `已关联任务「${sessionLinkTaskTitle}」`;
    checkSessionPickerTruncation(occupied.querySelector(".inbox-session-reason"), reason);
    const alternativeLabel = `选择会话：${sessionLinkAlternative}`;
    const confirm = named("关联并跟进", picker)!;
    occupied.click();
    check(confirm.disabled, "Clicking the disabled session enabled confirmation");
    await click(alternativeLabel, picker);
    occupied.focus();
    occupied.click();
    check(
      occupied.getAttribute("aria-pressed") === "false" &&
        document.activeElement !== occupied &&
        named(alternativeLabel, picker)?.getAttribute("aria-pressed") === "true",
      "Disabled session received focus or replaced the selected session",
    );
    checkSessionPickerWidth(picker);
    await capture("session-link-occupied-dark");
    await getCurrentWindow().setSize(new LogicalSize(1050, 700));
    await capture("session-link-narrow");
    checkSessionPickerWidth(picker);
    checkSessionPickerTruncation(occupied.querySelector(".inbox-session-title"), sessionLinkTitle);
    checkSessionPickerTruncation(occupied.querySelector(".inbox-session-reason"), reason);
    check(
      document.documentElement.scrollWidth <= innerWidth,
      "Session picker escaped the native window",
    );
    await click("取消", document.querySelector(".inbox-session-picker")!);
    check((await item(duplicate.id)).sessionId === undefined, "Cancel unexpectedly linked a task");
    check(errors.length === 0, errors.join("; "));
    return {
      taskId: linked.id,
      sessionId: before.sessionId,
      firstRun,
      followupRun: review.runId,
      reworkRun: delivered.runId,
      sessions: before.sessions,
      noNewConversation: true,
      preservedSource: true,
      savedEdits: true,
      disabledSessionRejected: true,
      sessionTextTruncatedWithoutHorizontalScroll: true,
      actualStages: ["running", "review", "done"],
      errors,
    };
  } finally {
    await post("/record/stop", {});
  }
}

async function connections() {
  await close();
  const hub = useHub.getState();
  const source = hub.newSession("single", "project-a");
  check(source, "Could not create original conversation");
  useHub
    .getState()
    .update({ page: "workbench", activeSession: source.id, activeWorkspace: "project-a" });
  await useHub.getState().send("BOARD_QUICK", [], { sessionId: source.id });
  await until(
    () =>
      useHub
        .getState()
        .sessions.find((s) => s.id === source.id)
        ?.messages.some((m) => m.role === "assistant" && m.status === "completed"),
    "original conversation completes",
  );
  const count = sessionCount();
  const taskCount = (await all()).length;
  // This fixture omits the app header that normally opens the execution overview.
  useHub.getState().update({ activityFloatEnabled: true });
  useExecutionFloat.setState({ manualOpen: true });
  await click("跟进为任务");
  await until(() => document.querySelector('[role="dialog"]'), "follow task dialog");
  await click("取消");
  check((await all()).length === taskCount, "Cancelled follow-up created a task");
  await click("跟进为任务");
  await until(
    () => named("确认创建") && !named("确认创建")!.disabled,
    "Agent generated conversation task draft",
  );
  check(
    field("任务名称")?.value === "完善登录页面的错误提示",
    "Task title was not generated by the Agent",
  );
  check(
    field("任务说明")?.value.includes("检查键盘操作"),
    "Task instruction was not summarized by the Agent",
  );
  await click("重新生成");
  await until(() => named("确认创建") && !named("确认创建")!.disabled, "regenerated task draft");
  check(
    (await all()).length === taskCount && sessionCount() === count,
    "Generating a draft created a task or a conversation",
  );
  await fill("任务名称", "原会话跟进验收");
  await click("确认创建");
  const linked = await until(
    async () => (await all()).find((i) => i.sessionId === source.id),
    "linked original task",
  );
  check(
    linked.executionLinked && taskInboxStage(linked) === "review",
    "Original task did not project real completed run",
  );
  check(sessionCount() === count, "Following original conversation created a duplicate session");
  await until(
    () => document.querySelector(".conversation-task-link")?.textContent?.includes("待审核"),
    "live conversation task status",
  );
  const header = document.querySelector<HTMLButtonElement>(".conversation-task-link button")!;
  header.click();
  await until(
    () => document.querySelector(".task-inbox-panel .inbox-task-detail"),
    "open linked task beside its session",
  );
  await tab("执行会话");
  await until(
    () =>
      document.querySelector(".task-inbox-panel")?.textContent?.includes("执行会话已在左侧打开"),
    "linked task reuses the open conversation",
  );
  const root = document.querySelector<HTMLElement>(".workbench > .conversation")!;
  check(
    root.querySelector('[aria-label="选择 Agent"]')?.textContent?.includes("Codex"),
    "Task conversation must display its selected Agent",
  );
  check(
    !root.textContent?.includes("任务隔离执行环境"),
    "Task conversation exposed a separate execution environment label",
  );
  const trigger = root.querySelector<HTMLButtonElement>(
    '.user-message-actions [aria-label="消息操作"]',
  )!;
  check(trigger, "Message task action menu is missing");
  const openMessageTask = async () => {
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
    );
    trigger.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }),
    );
    const action = await until(
      () =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (el) => el.textContent?.trim() === "创建任务…",
        ),
      "message to task menu item",
    );
    action.click();
    return until(
      () => document.querySelector<HTMLElement>('[role="dialog"]'),
      "message task dialog",
    );
  };
  for (const method of ["escape", "cancel", "close"]) {
    const dialog = await openMessageTask();
    if (method === "escape")
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    else if (method === "cancel") await click("取消", dialog);
    else dialog.querySelector<HTMLButtonElement>('.modal-header button[title="关闭弹窗"]')!.click();
    await until(
      () => !document.contains(dialog) && document.activeElement === trigger,
      "task dialog restores source menu focus via " + method,
    );
  }
  await openMessageTask();
  await until(
    () => named("确认创建") && !named("确认创建")!.disabled,
    "Agent generated selected-message draft",
  );
  await capture("task-connections-create-modal");
  await fill("任务名称", "消息事项独立任务验收");
  await click("确认创建");
  const pending = await until(
    async () => (await all()).find((i) => i.title === "消息事项独立任务验收"),
    "message task persisted",
  );
  check(
    pending.state === "pending" && !pending.sessionId && pending.source.sessionId === source.id,
    "Message task lost source or executed automatically",
  );
  check(sessionCount() === count, "Message task auto-created an execution session");
  useHub.getState().update({ page: "inbox" });
  await refreshTaskInbox();
  await open(pending);
  await tab("关联资源");
  const doc = await call<any>("plugin_requirements", {
    pluginId: "qa.task-delivery",
    action: "create",
    sessionId: source.id,
    args: {
      title: "挂载到任务的真实需求",
      text: "资源挂载验收正文",
      commandId: "task-resource-create",
    },
  });
  await click("挂载资源");
  await click("挂载：挂载到任务的真实需求");
  await until(
    () =>
      document.querySelector(".task-resource-row")?.textContent?.includes("挂载到任务的真实需求"),
    "resource attached",
  );
  let current = await item(pending.id);
  check(current.resources?.length === 1, "Resource association did not persist");
  const attached = document.querySelector<HTMLButtonElement>(
    ".task-resource-row .session-delivery-card",
  )!;
  attached.click();
  const modal = await until(
    () => document.querySelector<HTMLElement>(".task-inbox-delivery-modal"),
    "attached resource opened inside task",
  );
  stillInTaskPage();
  await until(
    async () =>
      (
        await call<any>("plugin_storage", {
          pluginId: "qa.task-delivery",
          key: "qa.task.scope",
          write: false,
          value: null,
        })
      )?.resource?.id === doc.id,
    "attached plugin reads exact record",
  );
  await click("返回任务", modal);
  await call("plugin_requirements", {
    pluginId: "qa.task-delivery",
    action: "edit",
    sessionId: source.id,
    args: {
      id: doc.id,
      expectedRevision: 1,
      text: "资源更新后的正文",
      commandId: "task-resource-edit",
    },
  });
  await click("刷新任务资源");
  await until(
    () => document.querySelector(".task-resource-row")?.textContent?.includes("正文 v2"),
    "latest resource revision",
  );
  await capture("task-connections-resources");
  await click("移除关联：挂载到任务的真实需求");
  await until(async () => !(await item(pending.id)).resources?.length, "unlink persisted");
  const retained = await call<any>("plugin_requirements", {
    pluginId: "qa.task-delivery",
    action: "get",
    sessionId: source.id,
    args: { id: doc.id },
  });
  check(retained.title === "挂载到任务的真实需求", "Removing link deleted original document");
  await click("挂载：挂载到任务的真实需求");
  current = await item(pending.id);
  const longTitle = "需要完整展示的需求标题：" + "会话任务与插件资源协同验收".repeat(6);
  const longResource = await call<{ id: string }>("plugin_requirements", {
    pluginId: "qa.task-delivery",
    action: "create",
    sessionId: source.id,
    args: { title: longTitle, text: "长标题布局验收", commandId: "task-resource-long-title" },
  });
  await click("刷新任务资源");
  await click("挂载：" + longTitle);
  await until(
    () =>
      [...document.querySelectorAll<HTMLElement>(".task-resource-row strong")].some((el) =>
        el.textContent?.includes(longTitle),
      ),
    "long title attached",
  );
  document.documentElement.dataset.theme = "dark";
  await capture("task-connections-resources-dark");
  await getCurrentWindow().setSize(new LogicalSize(1050, 700));
  await until(() => innerWidth <= 1050, "minimum native window");
  const title = [...document.querySelectorAll<HTMLElement>(".task-resource-row strong")].find(
    (el) => el.textContent?.includes(longTitle),
  )!;
  const lines = document.createRange();
  lines.selectNodeContents(title);
  check(
    getComputedStyle(title).whiteSpace === "normal" && lines.getClientRects().length > 1,
    "Long resource title did not wrap",
  );
  check(
    [...document.querySelectorAll<HTMLElement>(".task-resource-choice strong")].every(
      (el) => el.scrollWidth <= el.clientWidth + 1,
    ),
    "Picker resource title overflowed",
  );
  check(
    document.documentElement.scrollWidth <= innerWidth + 1,
    "Resource detail overflow escaped at minimum width",
  );
  await capture("task-connections-resources-minimum");
  document.documentElement.dataset.theme = "light";
  await getCurrentWindow().setSize(new LogicalSize(1440, 940));
  await until(() => innerWidth >= 1400, "restore native window after resources");
  await capture("task-connections-resources");
  const resourceExecution = await start(await item(pending.id));
  await stage(resourceExecution.id, "review");
  ids.connections = current.id;
  await close();
  await refreshTaskInbox();
  await open(linked);
  await supplementReview("BOARD_QUICK 请继续原会话核对");
  const rerun = await until(async () => {
    const result = await item(linked.id);
    return result.runId !== linked.runId && taskInboxStage(result) === "review"
      ? result
      : undefined;
  }, "linked session finishes a new run");
  check(
    rerun.sessionId === source.id && rerun.runId !== linked.runId,
    "Following task could not continue in original conversation",
  );
  await close();
  check(errors.length === 0, "Connection WebView errors: " + errors.join("\n"));
  return {
    linkedTask: linked.id,
    originalSession: source.id,
    messageTask: pending.id,
    resource: doc.id,
    longResource: longResource.id,
    resourceRun: resourceExecution.runId,
    continuedRun: rerun.runId,
  };
}

async function menuTooltips() {
  const tooltip = () => document.querySelector('[role="tooltip"]');
  const pointer = (target: Element) => {
    target.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
    );
    target.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }),
    );
  };
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
  const outside = document.querySelector(".inbox-board-scroll")!;
  for (const label of ["待澄清", "待执行", "执行中", "待审核", "已完成"]) {
    const trigger = named(label + "列操作")!;
    pointer(trigger);
    await until(menu, label + " column menu");
    await sleep(100);
    pointer(outside);
    await until(() => !menu(), "pointer dismissed " + label + " menu");
    await sleep(450);
    check(!tooltip(), "Pointer dismissal reopened the " + label + " tooltip");
  }
  const trigger = named("执行中列操作")!;
  const bounds = trigger.getBoundingClientRect();
  trigger.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      pointerType: "mouse",
      clientX: bounds.x + 8,
      clientY: bounds.y + 8,
    }),
  );
  await until(tooltip, "normal hover tooltip after menu dismissal");
  trigger.dispatchEvent(
    new PointerEvent("pointerout", {
      bubbles: true,
      pointerType: "mouse",
      relatedTarget: outside,
    }),
  );
  await until(() => !tooltip(), "tooltip disappeared after pointer leave");
  trigger.focus();
  await until(tooltip, "keyboard focus tooltip");
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  const keyboardMenu = await until(menu, "keyboard opened menu");
  keyboardMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !menu(), "Escape dismissed menu");
  await until(() => document.activeElement === trigger, "keyboard focus returned to menu trigger");
  await until(tooltip, "keyboard focus tooltip after Escape");
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await until(menu, "keyboard reopened menu");
  await sleep(100);
  pointer(outside);
  await until(() => !menu(), "pointer dismissed keyboard-opened menu");
  await sleep(450);
  check(!tooltip(), "Switching from keyboard to pointer reopened the tooltip");
  pointer(trigger);
  const pointerMenu = await until(menu, "pointer reopened menu");
  pointerMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !menu(), "Escape dismissed pointer-opened menu");
  await until(() => document.activeElement === trigger, "mixed-input keyboard focus returned");
  pointer(trigger);
  const actionMenu = await until(menu, "menu opened for task creation");
  const createAction = [...actionMenu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent?.trim() === "新建任务",
  );
  check(createAction, "Task creation menu item is missing");
  createAction.click();
  await until(() => field("任务名称"), "menu action opened task creation");
  await until(() => !tooltip(), "menu action dismissed the tooltip above task creation");
  await click("取消");
  return { pointerDismissals: 5, hover: true, keyboardFocus: true, menuAction: true };
}

async function emptyState() {
  check((await all()).length === 0, "Empty-state QA must use an empty isolated database");
  await until(
    () => document.querySelectorAll(".inbox-column-empty").length === 5,
    "all five column empty states",
  );
  check(!document.querySelector("[data-task-id]"), "Empty board rendered fake task cards");
  for (const node of document.querySelectorAll<HTMLElement>(".inbox-column-empty")) {
    check(getComputedStyle(node).textAlign === "center", "Column empty state must remain centered");
    check(
      !!node.querySelector(".lumo-empty-art svg") &&
        !!node.querySelector(".lumo-empty-title")?.textContent &&
        !node.querySelector(".lumo-empty-description, button"),
      "Empty column should only display an icon and a short message",
    );
  }
  await capture("empty-board-light");
  document.documentElement.dataset.theme = "dark";
  await capture("empty-board-dark");
  document.documentElement.dataset.theme = "light";
  const menus = await menuTooltips();
  await click("任务动态");
  const empty = await until(
    () => document.querySelector<HTMLElement>(".inbox-activity-empty"),
    "empty recent activity",
  );
  check(
    getComputedStyle(empty).textAlign === "left",
    "Empty activity must align with the activity list",
  );
  await capture("empty-recent-activity");
  await click("创建第一个任务");
  await until(() => field("任务名称"), "new task from empty activity");
  await until(
    () => !document.querySelector(".inbox-activity-popover"),
    "Activity overlay closed before task creation",
  );
  await click("取消");
  await click("在待澄清新建任务");
  await until(
    () => named("创建阶段")?.textContent?.includes("待澄清"),
    "column header action retained clarify stage",
  );
  await click("取消");
  await click("任务筛选");
  const filterWidth = document.querySelector(".inbox-filter-menu")!.getBoundingClientRect().width;
  check(filterWidth < 300, "Task filters inherited the wide default popover");
  await capture("compact-filter");
  await fill("搜索任务", "空状态隔离验收无匹配");
  await click("任务筛选");
  await until(
    () =>
      [...document.querySelectorAll(".inbox-column-empty .lumo-empty-title")].every((node) =>
        node.textContent?.includes("没有匹配"),
      ),
    "filtered empty-state wording",
  );
  await click("清除待执行列筛选");
  await until(
    () => !document.querySelector(".inbox-column-empty button"),
    "clear filters restored the simple column empty states",
  );
  await click("显示设置");
  const displayWidth = document.querySelector(".inbox-display-menu")!.getBoundingClientRect().width;
  check(displayWidth < 220, "Display settings inherited the wide default popover");
  await capture("compact-display");
  await click("显示设置");
  check((await all()).length === 0, "Inspecting and cancelling empty actions created task records");
  check(errors.length === 0, "WebView errors: " + errors.join("\n"));
  return {
    columns: 5,
    centeredColumns: true,
    leftAlignedActivity: true,
    emptyCreationStage: "clarify",
    filtersCleared: true,
    popoverWidths: { filter: filterWidth, display: displayWidth },
    menus,
    tasksCreated: 0,
    errors,
  };
}

const nativePointerEvents: {
  kind: string;
  target?: string;
  taskId?: string;
  x: number;
  y: number;
}[] = [];
document.addEventListener("pointerdown", (event) => {
  if (event.isTrusted)
    nativePointerEvents.push({
      kind: "down",
      target: (event.target as HTMLElement).className,
      taskId: (event.target as HTMLElement).closest<HTMLElement>("[data-task-id]")?.dataset.taskId,
      x: event.clientX,
      y: event.clientY,
    });
});
document.addEventListener("pointerup", (event) => {
  if (event.isTrusted)
    nativePointerEvents.push({
      kind: "up",
      target: (event.target as HTMLElement).className,
      taskId: (event.target as HTMLElement).closest<HTMLElement>("[data-task-id]")?.dataset.taskId,
      x: event.clientX,
      y: event.clientY,
    });
});

async function editing() {
  const incomplete = await taskInbox.submit(draft("澄清任务：必填项目", "BOARD_QUICK", ""), true);
  await until(() => card(incomplete.id), "incomplete clarification card");
  await open(incomplete);
  check(
    named("确认并执行")?.disabled && named("确认待执行")?.disabled,
    "Incomplete clarification can execute",
  );
  check(
    document.getElementById("inbox-execution-hint")?.textContent?.includes("请选择执行项目"),
    "Missing project has no actionable hint",
  );
  await fill("补充说明", "编辑保存后继续保留待澄清状态");
  await click("保存任务");
  const saved = await until(async () => {
    const current = await item(incomplete.id);
    return current.revision > incomplete.revision ? current : undefined;
  }, "saved clarification");
  check(
    saved.note.includes("编辑保存") && saved.stage === "clarify",
    "Save lost note or changed clarification without confirmation",
  );
  await capture("clarify-required-project");
  const projectPicker = named("执行项目")!;
  projectPicker.focus();
  projectPicker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  const option = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
        node.textContent?.includes("验收项目甲"),
      ),
    "project option",
  );
  option.focus();
  option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await until(
    () => named("确认待执行") && !named("确认待执行")!.disabled,
    "confirmation enabled after project selection",
  );
  await click("确认待执行");
  const ready = await stage(incomplete.id, "ready");
  check(
    !ready.sessionId && ready.workspaceId === "project-a",
    "Ready confirmation started an execution or lost project",
  );
  await close();
  const immediate = await taskInbox.create(
    draft("澄清任务：确认后直接执行"),
    "clarify",
    undefined,
    undefined,
    "确认隔离项目与验收范围",
  );
  await open(immediate);
  await click("确认并执行");
  const completed = await stage(immediate.id, "review");
  check(
    completed.sessionId && !completed.clarificationRequired,
    "Direct clarification execution failed",
  );
  await close();
  const menu = await taskInbox.create(
    draft("澄清任务：菜单确认"),
    "clarify",
    undefined,
    undefined,
    "按已填写内容执行",
  );
  const menuTrigger = await until(() => named("管理任务：" + menu.title), "task menu trigger");
  menuTrigger.focus();
  menuTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const menuItem = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (node) => node.textContent === "移至待执行",
      ),
    "clarification move menu",
  );
  check(menuItem.getAttribute("aria-disabled") !== "true", "Clarification move menu is disabled");
  menuItem.click();
  await stage(menu.id, "ready");
  return {
    savedTask: saved.id,
    confirmedTask: ready.id,
    executedTask: completed.id,
    menuTask: menu.id,
    errors,
  };
}

async function prepareNativeDrag({ scenario }: { scenario: string }) {
  await close();
  let entry: TaskInboxItem;
  if (scenario === "ready-running") entry = await item(ids.nativeDrag);
  else if (scenario === "unavailable-running") {
    entry = await taskInbox.create(draft("待执行：检查执行器缺失提示", "BOARD_QUICK"), "ready");
    useHub.getState().update({ detections: [] });
  } else if (scenario === "missing-ready")
    entry = await taskInbox.submit(draft("真实拖动：补全必填项", "BOARD_QUICK", ""), true);
  else
    entry = await taskInbox.create(
      draft("真实拖动：澄清后执行", "BOARD_HOLD"),
      "clarify",
      undefined,
      undefined,
      "已填写隔离项目与执行要求",
    );
  ids.nativeDrag = entry.id;
  const target = ["ready-running", "unavailable-running"].includes(scenario)
    ? "running"
    : scenario === "invalid-review"
      ? "review"
      : "ready";
  const source = await until(() => card(entry.id), "native drag source card");
  const scroller = document.querySelector<HTMLElement>(".inbox-board-scroll")!;
  scroller.scrollLeft = 0;
  source.scrollIntoView({ block: "nearest", inline: "nearest" });
  await getCurrentWindow().setFocus();
  await sleep(250);
  const from = source.getBoundingClientRect();
  const to = column(target)!.getBoundingClientRect();
  const scale = await getCurrentWindow().scaleFactor();
  const origin = await getCurrentWindow().innerPosition();
  const outer = await getCurrentWindow().outerSize();
  nativePointerEvents.length = 0;
  const x = origin.x / scale,
    y = origin.y / scale + outer.height / scale - innerHeight;
  return {
    id: entry.id,
    target,
    revision: entry.revision,
    preview: {
      left: from.x + to.x + to.width / 2 - (from.x + 40),
      top: from.y + Math.min(to.bottom - 35, to.y + 180) - (from.y + 25),
      width: from.width,
      height: from.height,
    },
    coordinates: [
      x + from.x + 40,
      y + from.y + 25,
      x + to.x + to.width / 2,
      y + Math.min(to.bottom - 35, to.y + 180),
    ],
  };
}

async function checkNativeDrag({
  id,
  target,
  scenario,
}: {
  id: string;
  target: string;
  scenario: string;
}) {
  await until(
    () =>
      nativePointerEvents.some((event) => event.kind === "down") &&
      nativePointerEvents.some((event) => event.kind === "up"),
    "trusted native pointer input",
  );
  check(!document.querySelector(".inbox-task-drag-preview"), "Released drag left a preview");
  if (scenario === "unavailable-running") {
    await until(
      () =>
        named("关闭任务详情") &&
        document.getElementById("inbox-execution-hint")?.textContent?.includes("未安装"),
      "unavailable ready drop opens actionable configuration hint",
    );
    const current = await item(id);
    check(current.stage === "ready" && !current.sessionId, "Unavailable task created an execution");
    await capture("native-drag-unavailable-executor");
    useHub.getState().update({ detections: [{ id: "codex", installed: true }] });
    await close();
  } else if (scenario === "invalid-review") {
    check((await item(id)).stage === "clarify", "Invalid drop changed task stage");
    check(!named("关闭任务详情"), "Invalid drop opened a task as a click");
    await capture("native-drag-invalid-review");
  } else if (scenario === "missing-ready") {
    await until(
      () =>
        named("确认并执行")?.disabled &&
        document.getElementById("inbox-execution-hint")?.textContent?.includes("请选择执行项目"),
      "incomplete drop opens editable task and missing project hint",
    );
    check((await item(id)).stage === "clarify", "Incomplete drag bypassed validation");
    await capture("native-drag-missing-project");
    await close();
  } else {
    await until(
      () => card(id)?.closest("[data-board-column]")?.getAttribute("data-board-column") === target,
      "trusted mouse drag updated board",
    );
    check(!named("关闭任务详情"), "Dragging also opened the task as a click");
    await capture("native-drag-" + scenario);
    if (target === "running") await taskInbox.action(await item(id), { action: "stop" });
  }
  check(errors.length === 0, "Native pointer WebView errors: " + errors.join("\n"));
  return { id, target, scenario, trustedEvents: [...nativePointerEvents], errors };
}

async function taskFixesPrepare() {
  await useHub.getState().scan("");
  const resource = useHub
    .getState()
    .resources.find((entry) => entry.kind === "skill" && entry.name === "task-fixes-shared");
  check(resource, "Shared resource was not scanned");
  useHub.getState().update({
    resources: useHub
      .getState()
      .resources.map((entry) => (entry.id === resource.id ? { ...entry, enabled: false } : entry)),
  });
  await useHub.getState().save();
  const entry = await taskInbox.create(
    {
      ...draft("拖入执行中：共享资源验收", "BOARD_HOLD TASK_FIXES_NATIVE"),
      note: `[@ id="resource:${resource.id}" label="task-fixes-shared"]`,
      mentionIds: ["resource:" + resource.id],
    },
    "ready",
  );
  ids.nativeDrag = entry.id;
  await until(() => card(entry.id), "ready task with a shared resource");
  await capture("task-fixes-ready");
  return {
    taskId: entry.id,
    resourcePath: resource.path,
    sharedRoot: useHub.getState().libraryRoot,
  };
}

async function taskFixesLayout({ theme, width }: { theme: "light" | "dark"; width: number }) {
  await close();
  useTheme.getState().set({ mode: theme });
  await getCurrentWindow().setSize(new LogicalSize(width, width === 1050 ? 700 : 940));
  await until(() => document.documentElement.dataset.theme === theme, "task fixes theme");
  const button = named("接入与测试")!;
  check(button, "Integration entry is missing");
  const style = getComputedStyle(button);
  check(
    style.borderTopWidth === "0px" && style.backgroundColor === "rgba(0, 0, 0, 0)",
    "Integration entry still has button chrome",
  );
  button.focus();
  check(document.activeElement === button, "Integration entry cannot receive keyboard focus");
  button.blur();
  document
    .querySelectorAll<HTMLButtonElement>(".lumo-message-close")
    .forEach((close) => close.click());
  check(document.documentElement.scrollWidth <= innerWidth + 1, "Task page overflows viewport");
  await capture(`task-fixes-${theme}-${width}`);
  return {
    theme,
    width,
    border: style.borderTopWidth,
    background: style.backgroundColor,
    keyboardFocusable: true,
    errors,
  };
}

async function inspectEditing({
  theme,
  width,
  incomplete,
}: {
  theme: "light" | "dark";
  width: number;
  incomplete?: boolean;
}) {
  await close();
  useTheme.getState().set({ mode: theme });
  await until(() => document.documentElement.dataset.theme === theme, "actual theme applied");
  await getCurrentWindow().setSize(new LogicalSize(width, width === 1050 ? 700 : 940));
  await sleep(150);
  const entry = incomplete
    ? await taskInbox.submit(draft("澄清任务：请选择执行项目", "BOARD_QUICK", ""), true)
    : await taskInbox.create(
        draft("澄清任务：确认执行范围", "BOARD_QUICK"),
        "clarify",
        undefined,
        undefined,
        "确认项目与验收要求后即可开始",
      );
  await open(entry);
  const buttons = ["保存任务", "确认待执行", "确认并执行"].map((label) => named(label));
  check(buttons.every(Boolean), "Clarification actions are missing");
  const boxes = buttons.map((button) => button!.getBoundingClientRect());
  check(
    boxes.every((box) => box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth),
    "Clarification actions overflow the viewport",
  );
  check(
    document.documentElement.scrollWidth <= innerWidth + 1,
    "Task detail overflows horizontally",
  );
  check(
    !!named("确认并执行")?.disabled === !!incomplete,
    "Direct execution does not reflect required fields",
  );
  if (!incomplete) named("确认并执行")!.focus();
  await capture(`clarification-${theme}-${width}${incomplete ? "-required" : ""}`);
  return {
    theme,
    width,
    height: innerHeight,
    taskId: entry.id,
    incomplete: !!incomplete,
    buttonsVisible: true,
  };
}

async function checkKeyboardExecution({ id }: { id: string }) {
  const completed = await until(
    () =>
      useTaskInbox
        .getState()
        .page.items.find((entry) => entry.id === id && entry.stage === "review" && entry.sessionId),
    "native Enter starts and completes clarified task",
    10000,
  );
  check(errors.length === 0, "Keyboard execution errors: " + errors.join("\n"));
  return {
    id,
    runId: completed.runId,
    sessionId: completed.sessionId,
    nativeKeyboard: true,
    errors,
  };
}

async function statusSync() {
  const cases = [];
  const cached = (id: string) =>
    useTaskInbox.getState().page.items.find((entry) => entry.id === id);
  const cachedStage = (id: string, target: string, runId?: string) =>
    until(
      () => {
        const entry = cached(id);
        return entry && taskInboxStage(entry) === target && (!runId || entry.runId === runId)
          ? entry
          : undefined;
      },
      `automatic task cache ${id} -> ${target}`,
      8000,
    );
  const boardStage = (id: string, target: string) =>
    until(
      () => card(id)?.closest("[data-board-column]")?.getAttribute("data-board-column") === target,
      `automatic board card ${id} -> ${target}`,
      8000,
    );
  for (const previous of ["review", "done"] as const) {
    const created = await start(await create(`原会话继续执行（${previous}）`));
    let entry = await cachedStage(created.id, "review");
    check(taskInboxNeedsAttention(entry), "Review must count toward the task badge");
    if (previous === "done") {
      entry = await taskInbox.move(entry, "done", undefined, "初始结果已验收");
      check(
        !taskInboxNeedsAttention(cached(entry.id)!),
        "Accepted task still counts toward the badge",
      );
    }
    await boardStage(entry.id, previous);
    const originalRun = entry.runId;
    const sessionId = entry.sessionId!;
    useHub
      .getState()
      .update({ page: "workbench", activeSession: sessionId, activeWorkspace: "project-a" });
    const editor = await until(
      () => document.querySelector<HTMLElement>(".conversation .tiptap"),
      "outer conversation composer",
    );
    editor.focus();
    document.execCommand("insertText", false, "BOARD_HOLD：继续完成原任务并检查状态同步");
    const sentAt = performance.now();
    await click("发送任务");
    useHub.getState().update({ page: "inbox" });
    await boardStage(entry.id, "running");
    const running = await cachedStage(entry.id, "running");
    const latency = Math.round(performance.now() - sentAt);
    check(
      running.runId && running.runId !== originalRun,
      "Continuation did not select the new actual execution run",
    );
    check(!taskInboxNeedsAttention(running), "Continued task still counts toward the badge");
    await until(
      () =>
        useHub
          .getState()
          .sessions.find((session) => session.id === sessionId)
          ?.messages.some((message) =>
            message.blocks.some((block) => block.text?.includes("BOARD_STREAM_HOLD")),
          ),
      "real continuation started",
    );
    await open(running);
    await until(
      () => document.querySelector(".inbox-task-detail-header")?.textContent?.includes("执行中"),
      "task detail shows running",
    );
    await capture(`status-${previous}-running`);
    await close();
    useHub.getState().update({ page: "workbench", activeSession: sessionId });
    void useHub
      .getState()
      .send("BOARD_RELEASE：完成本轮状态验收", [], { sessionId, immediate: true });
    const completed = await cachedStage(entry.id, "review");
    check(taskInboxNeedsAttention(completed), "Completed run did not restore review attention");
    useHub.getState().update({ page: "inbox" });
    await boardStage(entry.id, "review");
    const full = await item(entry.id);
    check(
      full.runId === completed.runId && full.sessionId === sessionId,
      "Task continuation changed conversation identity",
    );
    if (previous === "done")
      check(
        full.reviews.some((review) => review.verdict === "accept" && review.runId === originalRun),
        "Continuation lost the earlier review history",
      );
    cases.push({
      previous,
      taskId: entry.id,
      sessionId,
      originalRun,
      continuedRun: running.runId,
      finalRun: full.runId,
      runningLatencyMs: latency,
      finalStage: full.stage,
    });
  }
  check(errors.length === 0, "WebView errors: " + errors.join("\n"));
  return { cases, manualRefreshes: 0, attentionTransitionsVerified: true, errors };
}

const supplementaryEditor = () =>
  document.querySelector<HTMLElement>('[contenteditable="true"][aria-label="补充说明"]') as
    (HTMLElement & { editor: any }) | null;

async function composerPrepare() {
  const marker = "TASK_COMPOSER_EXECUTION_" + Date.now();
  const entry = await taskInbox.create(
    draft("补充说明：图片与资源验收", "BOARD_QUICK " + marker),
    "clarify",
  );
  await open(entry);
  const element = await until(() => supplementaryEditor(), "supplementary rich editor");
  element.scrollIntoView({ block: "center" });
  element.editor.commands.setContent("请结合图片与文件验收任务。", { contentType: "markdown" });
  const resources = await until(() => {
    const selected = useHub
      .getState()
      .resources.filter((resource) => resource.path.includes("task-composer"));
    return selected.some((resource) => resource.kind === "skill") &&
      selected.some((resource) => resource.kind === "mcp")
      ? selected
      : undefined;
  }, "scanned task project skill and MCP");
  useHub.getState().update({
    resources: useHub
      .getState()
      .resources.map((resource) =>
        resources.some((entry) => entry.id === resource.id)
          ? { ...resource, enabled: false }
          : resource,
      ),
  });
  await sleep(100);
  for (const kind of ["skill", "mcp"]) {
    const query = resources.find((resource) => resource.kind === kind)!.name;
    element.editor.commands.setTextSelection(element.editor.state.doc.content.size - 1);
    element.editor.view.focus();
    await sleep(100);
    element.editor.commands.insertContent(" @" + query);
    let option: HTMLElement;
    try {
      option = await until(
        () =>
          [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
            option.textContent?.includes(query),
          ),
        "@ task resource " + query,
      );
    } catch (error) {
      await capture("task-composer-reference-failure");
      throw Error(
        String(error) +
          "\nEditor: " +
          element.outerHTML +
          "\nResources: " +
          JSON.stringify(resources.map(({ id, name, path, kind }) => ({ id, name, path, kind }))) +
          "\nActive: " +
          document.activeElement?.outerHTML,
      );
    }
    if (kind === "mcp") await capture("task-composer-reference-menu");
    option.click();
    await until(() => !document.querySelector(".mention-popup"), "resource suggestion closed");
  }
  check(
    element.querySelectorAll('[data-type="mention"]').length === 2,
    "Skill and MCP mentions were not inserted",
  );
  element.focus();
  element.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
  );
  check(!(await item(entry.id)).sessionId, "Enter in supplementary form started a task");
  const transfer = new DataTransfer();
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#edf2f7";
  context.fillRect(0, 0, 640, 360);
  context.fillStyle = "#ffffff";
  context.fillRect(24, 24, 592, 312);
  context.fillStyle = "#2459b8";
  context.fillRect(24, 24, 592, 52);
  context.fillStyle = "#ffffff";
  context.font = "20px system-ui";
  context.fillText("Task attachment acceptance", 44, 58);
  context.fillStyle = "#253044";
  context.fillText("Image and document context", 44, 116);
  context.fillStyle = "#d9e6fb";
  context.fillRect(44, 142, 552, 110);
  context.fillStyle = "#4074c9";
  context.fillRect(64, 166, 116, 64);
  const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), (c) =>
    c.charCodeAt(0),
  );
  transfer.items.add(new File([bytes], "task-paste.png", { type: "image/png" }));
  element.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
  await until(() => named("移除附件 task-paste.png"), "pasted image thumbnail");
  await click("移除附件 task-paste.png");
  check(!named("移除附件 task-paste.png"), "Image removal failed");
  element.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
  await until(() => named("预览 task-paste.png"), "pasted image reimport");
  const files = new DataTransfer();
  files.items.add(
    new File(["TASK_COMPOSER_FILE_CONTENT"], "task-drop.txt", { type: "text/plain" }),
  );
  document
    .querySelector(".inbox-composer")!
    .dispatchEvent(new DragEvent("drop", { dataTransfer: files, bubbles: true, cancelable: true }));
  await until(() => named("移除附件 task-drop.txt"), "dropped file card");
  await until(() => !named("保存任务")?.disabled, "file imports finished");
  await click("保存任务");
  const saved = await item(entry.id);
  check(
    saved.mentionIds?.length === 2 && saved.attachments?.length === 2,
    "Supplementary inputs were not stored",
  );
  check(
    resources.filter((resource) => saved.mentionIds!.includes("resource:" + resource.id)).length ===
      2,
    "Stored mention IDs differ from selected resources",
  );
  await close();
  await open(saved);
  const restored = await until(() => supplementaryEditor(), "reopened supplementary editor");
  check(
    restored.querySelectorAll('[data-type="mention"]').length === 2,
    "Reopening lost rich resource references",
  );
  check(
    named("预览 task-paste.png") && named("移除附件 task-drop.txt"),
    "Reopening lost attachments",
  );
  await click("预览 task-paste.png");
  await until(() => document.querySelector(".image-viewer img"), "full image preview");
  await capture("task-composer-image-preview");
  const dialog = document.querySelector('[role="dialog"]')!;
  await click("关闭图片预览", dialog);
  await until(() => !document.querySelector('[role="dialog"]'), "image preview closed");
  await capture("task-composer-saved");
  await click("添加文件或图片");
  const project = useHub
    .getState()
    .workspaces.find((workspace) => workspace.id === saved.workspaceId)!.path;
  return {
    id: saved.id,
    marker,
    path: project + "/task-file.txt",
    mentionIds: saved.mentionIds,
    syntheticPasteAndDrop: true,
    saveAndReopen: true,
    enterIsNewline: true,
  };
}

async function composerExecute(prepared: { id: string; marker: string }) {
  await until(() => named("移除附件 task-file.txt"), "real native file picker imported task file");
  await until(() => !named("确认并执行")?.disabled, "imports finished before confirmation");
  await click("保存任务");
  const saved = await item(prepared.id);
  check(saved.attachments?.length === 3, "Native file selection did not persist");
  await close();
  await open(saved);
  const restored = await until(() => supplementaryEditor(), "second restored task editor");
  restored.editor.commands.setTextSelection(restored.editor.state.doc.content.size - 1);
  restored.editor.view.focus();
  await sleep(100);
  restored.editor.commands.insertContent(" 重新打开后继续补充要求。");
  // Programmatic Tiptap updates occur outside React's discrete input event.
  // Allow the parent draft to commit before clicking the execution button.
  await sleep(100);
  await click("确认并执行");
  const completed = await stage(prepared.id, "review");
  const session = useHub.getState().sessions.find((session) => session.id === completed.sessionId);
  const first = session?.messages.find((message) => message.role === "user");
  check(
    first?.mentionIds?.length === 2 && first.attachments?.length === 3,
    "Execution conversation lost supplementary inputs",
  );
  check(completed.note.includes("重新打开后"), "Editing after reopen lost note");
  const demo = await taskInbox.create(
    {
      ...draft("补充说明：布局与预览", "BOARD_QUICK"),
      note: completed.note,
      mentionIds: completed.mentionIds,
      attachments: completed.attachments,
    },
    "clarify",
  );
  await close();
  check(errors.length === 0, "Task composer page errors: " + errors.join("\n"));
  return {
    ...prepared,
    id: demo.id,
    executedTask: completed.id,
    sessionId: completed.sessionId,
    nativeFilePicker: true,
    attachments: saved.attachments.map((attachment) => ({
      name: attachment.name,
      size: attachment.size,
    })),
    errors,
  };
}

async function composerLayout({
  id,
  theme,
  width,
}: {
  id: string;
  theme: "light" | "dark";
  width: number;
}) {
  await close();
  useTheme.getState().set({ mode: theme });
  await getCurrentWindow().setSize(new LogicalSize(width, width === 1050 ? 700 : 940));
  await until(
    () => document.documentElement.dataset.theme === theme && innerWidth === width,
    "task composer theme and viewport",
  );
  await open(await item(id));
  const element = await until(() => supplementaryEditor(), "task composer layout editor");
  element.scrollIntoView({ block: "center" });
  await sleep(120);
  const rect = document.querySelector(".inbox-composer")!.getBoundingClientRect();
  check(
    rect.width >= 250 && rect.right <= innerWidth && rect.left >= 0,
    "Task composer overflows window",
  );
  const actions = ["保存任务", "确认待执行", "确认并执行"].map((label) =>
    named(label)!.getBoundingClientRect(),
  );
  check(
    actions.every((rect) => rect.bottom <= innerHeight && rect.right <= innerWidth),
    "Task footer obscured by rich editor",
  );
  await capture(`task-composer-${theme}-${width}`);
  return { theme, width, editorWidth: rect.width, footerVisible: true, attachments: 3, errors };
}

async function refinedTaskForm() {
  await close();
  useTheme.getState().set({ mode: "light" });
  await click("在待澄清新建任务");
  const modal = document.querySelector(".task-inbox-create-modal")!;
  check(!modal.querySelector(".inbox-create-validation"), "Empty form shows a title warning");
  check(named("创建任务", modal)?.disabled, "Empty title must still prevent creation");
  const stageRect = named("创建阶段", modal)!.getBoundingClientRect();
  const titleLabel = field("任务名称")!.closest(".inbox-field")!;
  const stageToTitleGap = titleLabel.getBoundingClientRect().top - stageRect.bottom;
  check(stageToTitleGap >= 19, "Creation stage is touching the task name");
  await fill("任务名称", "表单精简：保留补充说明与操作权限");
  await fill("任务说明", "BOARD_QUICK 验证精简后的任务表单");
  await fill("补充说明", "统一输入补充要求，不再单独填写待澄清内容。");
  check(!field("待澄清内容"), "Removed clarification input is still present");
  const settings = modal.querySelector<HTMLDetailsElement>(".inbox-execution-settings")!;
  check(
    modal.querySelectorAll('[aria-label="操作权限"]').length === 1 &&
      settings &&
      !settings.open &&
      settings.querySelector("summary")?.textContent?.includes("请求批准"),
    "Task permission must have one control in a collapsed section with its current value",
  );
  settings.querySelector("summary")!.click();
  await until(() => settings.open, "execution settings expanded");
  const permission = named("操作权限", modal)!;
  permission.focus();
  permission.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  const auto = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent === "自动审批",
      ),
    "auto permission option",
  );
  auto.focus();
  auto.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await until(() => permission.textContent?.includes("自动审批"), "permission selected");
  settings.querySelector("summary")!.click();
  check(!settings.open, "Execution settings cannot collapse after selection");
  check(
    settings.querySelector("summary")?.textContent?.includes("自动审批"),
    "Collapsed settings did not update the selected permission",
  );
  const composer = modal.querySelector(".inbox-composer")!;
  const inputRect = composer.getBoundingClientRect();
  const attach = named("添加文件或图片", modal)!;
  const attachRect = attach.getBoundingClientRect();
  check(
    attachRect.left >= inputRect.left &&
      attachRect.right <= inputRect.right &&
      attachRect.top >= inputRect.top &&
      attachRect.bottom <= inputRect.bottom &&
      !attach.textContent?.trim(),
    "Attachment entry must be an icon inside the supplementary input",
  );
  check(
    !modal.querySelector(".inbox-composer-hint") && !modal.textContent?.includes("Enter 换行"),
    "Supplementary input still shows redundant help text",
  );
  await capture("refined-create-form-light");
  await click("创建任务", modal);
  const listed = await until(
    async () => (await all()).find((entry) => entry.title === "表单精简：保留补充说明与操作权限"),
    "clarification task created without separate input",
  );
  // Board summaries omit the supplementary note. Verify the saved full detail.
  const created = await item(listed.id);
  check(
    taskInboxStage(created) === "clarify" &&
      created.permissionMode === "auto" &&
      created.note.includes("统一输入补充要求"),
    "Refined form lost the task stage, permission, or note",
  );
  await close();
  return {
    taskId: created.id,
    stageToTitleGap,
    clarificationInputRemoved: true,
    attachmentIconInsideInput: true,
    permissionControls: 1,
    permissionCollapsedByDefault: true,
    emptyTitleWarningRemoved: true,
    permissionSaved: created.permissionMode,
    stage: taskInboxStage(created),
    errors,
  };
}

async function refinedTaskFormLayout({
  id,
  theme,
  width,
}: {
  id: string;
  theme: "light" | "dark";
  width: number;
}) {
  await close();
  useTheme.getState().set({ mode: theme });
  await getCurrentWindow().setSize(new LogicalSize(width, width === 1050 ? 700 : 940));
  await until(
    () => document.documentElement.dataset.theme === theme && innerWidth === width,
    "task form theme and viewport",
  );
  const inspect = async (root: Element) => {
    const composer = root.querySelector<HTMLElement>(".inbox-composer")!;
    const title = root.querySelector<HTMLElement>('[aria-label="任务名称"]')!;
    const instruction = root.querySelector<HTMLElement>('[aria-label="任务说明"]')!;
    const note = root.querySelector<HTMLElement>('[aria-label="补充说明"]')!;
    const background = getComputedStyle(composer).backgroundColor;
    check(background === getComputedStyle(title).backgroundColor, "Input backgrounds differ");
    check(background !== "rgba(0, 0, 0, 0)", "Supplementary input has no background");
    const gaps = [...root.querySelectorAll<HTMLElement>(".inbox-field")]
      .filter(visible)
      .map((group) => {
        const label = group.querySelector<HTMLElement>(":scope > span")!;
        const control = label.nextElementSibling!;
        return control.getBoundingClientRect().top - label.getBoundingClientRect().bottom;
      });
    check(
      gaps.every((gap) => Math.abs(gap - 8) <= 1),
      "Field labels have inconsistent spacing",
    );
    const resting = getComputedStyle(composer).borderColor;
    for (const element of [title, instruction, note]) {
      element.focus({ preventScroll: true });
      check(
        getComputedStyle(element).outlineStyle === "none" &&
          getComputedStyle(composer).outlineStyle === "none" &&
          getComputedStyle(composer).boxShadow === "none",
        "Focused input has an outer ring or shadow",
      );
    }
    check(getComputedStyle(composer).borderColor !== resting, "Editor focus has no visible state");
    const settings = root.querySelector<HTMLDetailsElement>(".inbox-execution-settings")!;
    check(!settings.open, "Permission is expanded by default");
    const rect = composer.getBoundingClientRect();
    check(rect.right <= innerWidth && rect.left >= 0, "Supplementary input overflows window");
    note.scrollIntoView({ block: "center" });
    return { background, labelGaps: gaps, composerWidth: rect.width, outerFocusRing: false };
  };
  await click("在待澄清新建任务");
  const modal = document.querySelector(".task-inbox-create-modal")!;
  const create = await inspect(modal);
  await capture(`task-form-create-${theme}-${width}`);
  await click("取消", modal);
  await until(() => !document.querySelector(".task-inbox-create-modal"), "creation dialog closed");
  await open(await item(id));
  const detail = document.querySelector(".inbox-task-detail")!;
  const edit = await inspect(detail);
  check(
    field("补充说明")?.textContent?.includes("统一输入补充要求"),
    "Reopening lost supplementary text",
  );
  await capture(`task-form-edit-${theme}-${width}`);
  await close();
  check(errors.length === 0, "Task form page errors: " + errors.join("\n"));
  return { theme, width, create, edit, saveAndReopen: true, errors };
}

async function prepareDragFeedback({ scenario }: { scenario: string }) {
  await close();
  useTheme.getState().set({ mode: scenario === "cancel" ? "dark" : "light" });
  document.documentElement.dataset.motion = scenario === "cancel" ? "reduce" : "system";
  await getCurrentWindow().setSize(new LogicalSize(1440, 940));
  await until(() => innerWidth === 1440, "drag feedback viewport");
  return prepareNativeDrag({ scenario });
}

async function inspectDragFeedback({
  id,
  scenario,
  preview: expected,
}: {
  id: string;
  scenario: string;
  preview: { left: number; top: number; width: number; height: number };
}) {
  const preview = await until(
    () => {
      const element = document.querySelector<HTMLElement>(".inbox-task-drag-preview");
      if (!element) return;
      const rect = element.getBoundingClientRect();
      return Math.abs(rect.left - expected.left) <= 1.5 && Math.abs(rect.top - expected.top) <= 1.5
        ? element
        : undefined;
    },
    "card preview follows trusted pointer to target",
    15000,
  );
  const source = card(id)!;
  const rect = preview.getBoundingClientRect();
  check(
    Math.abs(rect.width - expected.width) <= 1 &&
      Math.abs(rect.height - expected.height) <= 1 &&
      preview.textContent?.includes(source.querySelector(".inbox-task-title")!.textContent!) &&
      preview.textContent?.includes("Codex"),
    "Dragged preview lost card geometry or content",
  );
  check(
    getComputedStyle(preview).pointerEvents === "none" &&
      preview.getAttribute("aria-hidden") === "true" &&
      Number(getComputedStyle(source).opacity) < 0.5 &&
      document.elementFromPoint(rect.left + 5, rect.top + 5)?.closest("[data-board-column]"),
    "Drag preview blocks hit testing or has no source placeholder",
  );
  check(
    scenario === "invalid-review"
      ? !document.querySelector(".inbox-column.drop-active")
      : !!document.querySelector(".inbox-column.drop-active"),
    "Drag feedback does not match destination validity",
  );
  await capture("drag-preview-" + scenario);
  return {
    scenario,
    pointerError: { x: rect.left - expected.left, y: rect.top - expected.top },
    width: rect.width,
    height: rect.height,
    pointerEvents: getComputedStyle(preview).pointerEvents,
    reducedMotion: document.documentElement.dataset.motion === "reduce",
    sourcePlaceholder: true,
  };
}

const jobs: Record<string, (args: any) => Promise<unknown>> = {
  ...taskColumnChecks({
    click,
    fill,
    capture,
    all,
    until,
    errors,
    record: async (action, name) => {
      const result = await post("/record/" + action, { name });
      check(result.ok, "Native column recording " + action);
    },
  }),
  ...taskFileActionsChecks({ click, fill, capture, all, until, errors, post }),
  ...taskAutomationChecks({
    click,
    fill,
    capture,
    all,
    until,
    errors,
    roleStarted: async (title) => (await post("/role-selection-started", { title })).json(),
    record: async (action, name) => {
      const result = await post("/record/" + action, { name });
      check(result.ok, "Native recording " + action);
    },
  }),
  ...taskSummaryChecks({ click, fill, capture, all, until, errors }),
  composerDebug: async () => ({
    html: supplementaryEditor()?.outerHTML,
    active: document.activeElement?.outerHTML,
    suggestions: document.querySelector(".mention-popup")?.outerHTML,
    resources: useHub
      .getState()
      .resources.filter((resource) => resource.path.includes("task-composer"))
      .map(({ id, name, path, kind }) => ({ id, name, path, kind })),
    workspace: useHub.getState().workspaces,
  }),
  composerPrepare,
  composerExecute,
  composerLayout,
  refinedTaskForm,
  refinedTaskFormLayout,
  prepareDragFeedback,
  inspectDragFeedback,
  editing,
  taskFixesPrepare,
  taskFixesLayout,
  prepareNativeDrag,
  checkNativeDrag,
  inspectEditing,
  checkKeyboardExecution,
  statusSync,
  emptyState,
  seed,
  layout,
  creation,
  drag,
  conversation,
  review,
  delete: remove,
  integration,
  regressions,
  continuous,
  snapshot,
  pluginDelivery,
  persistence,
  connections,
  sessionLinksPrepare,
  sessionLinksVerify,
};

void (async () => {
  try {
    localStorage.setItem("lumo.telemetry", "false");
    initializeTheme();
    const bootstrap = await (await fetch(endpoint + "/bootstrap")).json();
    const prior = await call<any>("load_state");
    if (
      !prior?.agents?.some(
        (agent: any) =>
          agent.command === bootstrap.agent.command &&
          agent.args?.includes(bootstrap.agent.args[0]),
      )
    ) {
      await call("save_state", {
        snapshot: {
          ...initial,
          agents: [bootstrap.agent],
          profiles: [],
          roles: bootstrap.automation
            ? [
                {
                  id: "qa-writer",
                  name: "文档检查专家",
                  identity: "编写文档并验证输出。AUTOMATION_ROLE_IDENTITY",
                  agentId: "codex",
                  profileId: "",
                  nativeModel: "automation-fixture",
                  configurationVersion: 3,
                  mentionIds: [],
                },
                {
                  id: "qa-reviewer",
                  name: "质量复核专家",
                  identity: "核对实际检查与交付。AUTOMATION_REVIEWER_IDENTITY",
                  agentId: "codex",
                  profileId: "",
                  nativeModel: "automation-fixture",
                  configurationVersion: 2,
                  avatar: "preset:shield",
                  mentionIds: [],
                },
                {
                  id: "qa-designer",
                  name: "交互设计专家",
                  identity: "完善界面交互与无障碍。AUTOMATION_DESIGNER_IDENTITY",
                  agentId: "codex",
                  profileId: "",
                  nativeModel: "automation-fixture",
                  configurationVersion: 1,
                  avatar: "preset:palette",
                  mentionIds: [],
                },
              ]
            : [],
          resources: [],
          plugins: [],
          workspaces: [
            { id: "project-a", name: "验收项目甲", path: bootstrap.project },
            {
              id: "project-b",
              name: "验收项目乙",
              path: bootstrap.fileActionsRun ? bootstrap.otherGit : bootstrap.project,
            },
            { id: "project-pending", name: "尚未执行的项目", path: bootstrap.project },
            { id: "project-empty", name: "空项目", path: bootstrap.project },
          ],
          sessions: [],
          schedules: [],
          petEnabled: false,
          hostEventCursor: 0,
          hostSessionRevision: 0,
        },
      });
    }
    await useHub.getState().init();
    useHub.getState().update({ page: "inbox", detections: [{ id: "codex", installed: true }] });
    await initTaskInbox();
    createRoot(document.getElementById("root")!).render(<TaskConnectionWorkbench />);
    await until(
      () => document.querySelector(".inbox-workbench-header"),
      "production task board mount",
    );
    let polling = false;
    setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const pending = await (await fetch(endpoint + "/poll")).json();
        for (const job of pending) {
          try {
            await post("/progress", job.kind);
            const handler = jobs[job.kind];
            if (!handler) throw Error("Unknown task board QA job: " + job.kind);
            await post("/reply/" + job.id, { result: await handler(job.args) });
          } catch (error) {
            await post("/reply/" + job.id, {
              error: String(error) + "\n" + ((error as Error).stack || ""),
            });
          }
        }
      } finally {
        polling = false;
      }
    }, 100);
    await post("/ready", { ready: true });
  } catch (error) {
    await post("/error", { error: String(error) + "\n" + ((error as Error).stack || "") });
  }
})();
