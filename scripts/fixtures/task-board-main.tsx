// Mounted only by verify-task-board-ui.mjs. All task operations use production
// services and native commands; only the external agent is a controlled peer.
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { TaskInboxPage } from "../../apps/desktop/src/components/TaskInbox";
import { Conversation } from "../../apps/desktop/src/components/Conversation";
import { ActivityFloat } from "../../apps/desktop/src/components/ActivityFloat";
import { SessionTaskDialog } from "../../apps/desktop/src/components/ConversationTask";
import { call } from "../../apps/desktop/src/lib/bridge";
import { initial } from "../../apps/desktop/src/lib/hub-defaults";
import { useHub } from "../../apps/desktop/src/lib/store";
import { initTaskInbox, taskInbox, refreshTaskInbox } from "../../apps/desktop/src/lib/task-inbox";
import { initializeTheme } from "../../apps/desktop/src/lib/theme";
import { useExecutionFloat } from "../../apps/desktop/src/lib/execution-float-state";
import { refreshSessionDeliveries } from "../../apps/desktop/src/lib/session-deliveries";
import type { Plugin } from "../../apps/desktop/src/lib/types";
import { taskInboxStage } from "../../packages/protocol/task-inbox";
import type { TaskInboxDraft, TaskInboxItem } from "../../packages/protocol/task-inbox";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../packages/ui/style.less";

function TaskConnectionWorkbench() {
  const page = useHub((s) => s.page);
  return (
    <>
      <div style={{ height: "100vh", display: "flex", width: "100%" }}>
        {page === "workbench" ? (
          <div className="workbench" style={{ flex: 1 }}>
            <Conversation />
            <ActivityFloat />
          </div>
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
  !!(element as HTMLElement).offsetParent || element.getClientRects().length > 0;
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
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) =>
      visible(button) &&
      (button.getAttribute("aria-label") === name || button.textContent?.trim() === name),
  );
const click = async (name: string, root: ParentNode = document) => {
  const button = await until(() => {
    const found = named(name, root);
    return found && !found.disabled ? found : undefined;
  }, "button " + name);
  button.focus();
  button.click();
  await sleep(100);
};
const field = (name: string) =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label=${JSON.stringify(name)}]`,
  );
const fill = async (name: string, text: string) => {
  const element = await until(() => field(name), "field " + name);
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
  await click("查看任务：" + entry.title);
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
const stillInTaskPage = () =>
  check(
    useHub.getState().page === "inbox" && !!document.querySelector(".task-inbox-page"),
    "Task operation navigated away from task board",
  );
const capture = async (name: string) => {
  await sleep(250);
  const result = await (
    await post("/capture/" + name, {
      html:
        document.querySelector('[role="dialog"]')?.outerHTML ||
        document.querySelector(".task-inbox-page")?.outerHTML,
      theme: document.documentElement.dataset.theme,
      width: innerWidth,
      height: innerHeight,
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
    if (target === "clarify") await fill("待澄清内容", "请确认只需处理隔离测试项目");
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
  const draggable = source.matches("[draggable=true]")
    ? source
    : source.querySelector<HTMLElement>("[draggable=true]") || source;
  const transfer = new DataTransfer();
  draggable.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }),
  );
  await sleep(100);
  destination.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }),
  );
  await sleep(100);
  destination.dispatchEvent(
    new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
  );
  draggable.dispatchEvent(
    new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: transfer }),
  );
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
  const beforeInvalid = await item(a.id);
  await dragCard(a.id, column("done")!);
  const afterInvalid = await item(a.id);
  check(
    taskInboxStage(afterInvalid) === "ready" &&
      !afterInvalid.sessionId &&
      afterInvalid.revision === beforeInvalid.revision,
    "Invalid drop fabricated completion or a run",
  );
  await dragCard(a.id, column("running")!);
  const real = await stage(a.id, "review");
  check(
    real.state === "started" && real.sessionId && real.runId,
    "Valid ready-to-running drop did not create a real execution",
  );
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
  await tab("交付与审核");
  const link = await until(
    () =>
      [...document.querySelectorAll<HTMLAnchorElement>(".inbox-review-content a")].find(
        (node) => node.textContent === "查看隔离交付文档",
      ),
    "review artifact markdown link",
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
  await click("提出修改");
  await fill("修改意见", "BOARD_QUICK：补充隔离项目的验收结果。");
  await click("提交修改并继续");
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
  await tab("交付与审核");
  await click("通过审核");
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
  await click("显示设置");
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
  await until(() => document.querySelector("dialog.lumo-confirm[open]"), "delete confirmation");
  await click("取消", document.querySelector("dialog.lumo-confirm[open]")!);
  check(
    (await all()).some((entry) => entry.id === one.id) &&
      (await all()).some((entry) => entry.id === two.id) &&
      taskInboxStage(await item(running.id)) === "running",
    "Cancelling permanent deletion removed task records",
  );
  await click("永久删除所选");
  const confirm = await until(
    () => document.querySelector("dialog.lumo-confirm[open]"),
    "delete confirmation again",
  );
  await click("永久删除", confirm);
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
  for (const label of ["任务", "来源记录", "交付与审核", "执行会话"]) {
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
  const boardParent = boardScroll.parentElement!;
  check(
    boardParent.getBoundingClientRect().right - boardScroll.getBoundingClientRect().right >= 5,
    "Board scrollbar touches the right edge",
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
  await tab("来源记录");
  await until(
    () => document.querySelector(".inbox-detail-document .markdown h2"),
    "source Markdown heading",
  );
  await until(
    () => document.querySelector('.inbox-detail-document [aria-label="Mermaid 流程图"] svg'),
    "inline Mermaid SVG",
  );
  const node = document.querySelector<SVGRectElement>(
    '.inbox-detail-document [aria-label="Mermaid 流程图"] .node rect',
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
  await tab("交付与审核");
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
  await until(() => document.querySelector(".inbox-task-detail"), "navigate to linked task");
  await tab("执行会话");
  const root = document.querySelector<HTMLElement>(".inbox-task-conversation")!;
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
  await tab("交付与审核");
  await click("提出修改");
  await fill("修改意见", "BOARD_QUICK 请继续原会话核对");
  await click("提交修改并继续");
  const rerun = await stage(linked.id, "review");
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
  await until(() => field("待澄清内容"), "column header action retained clarify stage");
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

const jobs: Record<string, (args: any) => Promise<unknown>> = {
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
          roles: [],
          resources: [],
          plugins: [],
          workspaces: [
            { id: "project-a", name: "验收项目甲", path: bootstrap.project },
            { id: "project-b", name: "验收项目乙", path: bootstrap.project },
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
