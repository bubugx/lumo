import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import {
  taskInboxCanMove,
  taskInboxStage,
  type TaskInboxAction,
  type TaskInboxDraft,
  type TaskInboxItem,
  type TaskInboxPage,
  type TaskInboxStage,
} from "@lumo/protocol/task-inbox";
import { call, desktop, uid } from "./bridge";
import { syncHostProjection, useHub } from "./store";

export const emptyInboxPage: TaskInboxPage = {
  items: [],
  total: 0,
  counts: { pending: 0, started: 0, dismissed: 0 },
};
export const useTaskInbox = create<{ page: TaskInboxPage; error: string }>(() => ({
  page: emptyInboxPage,
  error: "",
}));
let refresh: Promise<void> | undefined;
let refreshAgain = false;
async function listAllInboxItems(): Promise<TaskInboxPage> {
  let offset = 0;
  const collected = new Map<string, TaskInboxItem>();
  let counts = emptyInboxPage.counts;
  for (;;) {
    const page = await call<TaskInboxPage>("task_inbox_list", { offset, limit: 100 });
    counts = page.counts;
    for (const item of page.items) if (item.state !== "dismissed") collected.set(item.id, item);
    offset += page.items.length;
    if (!page.items.length || offset >= page.total) break;
  }
  const items = [...collected.values()].sort(
    (a, b) => (a.order ?? -a.createdAt) - (b.order ?? -b.createdAt) || b.createdAt - a.createdAt,
  );
  return { items, total: items.length, counts };
}
export function refreshTaskInbox() {
  if (refresh) {
    refreshAgain = true;
    return refresh;
  }
  return (refresh ??= listAllInboxItems()
    .then((page) => {
      useTaskInbox.setState({ page, error: "" });
    })
    .catch((error) => {
      useTaskInbox.setState({ error: String(error) });
    })
    .finally(() => {
      refresh = undefined;
      if (refreshAgain) {
        refreshAgain = false;
        void refreshTaskInbox();
      }
    }));
}
let initialized = false;
let runtimeRefresh: ReturnType<typeof setTimeout> | undefined;
export async function initTaskInbox() {
  if (!desktop || initialized) return;
  initialized = true;
  await listen("task-inbox-changed", () => {
    void refreshTaskInbox();
  });
  await listen<{ kind: string }>("host-record", ({ payload }) => {
    if (
      !["queue.", "session.", "message.", "agent."].some((prefix) =>
        payload.kind.startsWith(prefix),
      ) ||
      runtimeRefresh
    )
      return;
    runtimeRefresh = setTimeout(() => {
      runtimeRefresh = undefined;
      void refreshTaskInbox();
    }, 350);
  });
  await refreshTaskInbox();
}
export const inboxDraft = (item?: TaskInboxItem): TaskInboxDraft => ({
  title: item?.title || "",
  instruction: item?.instruction || "",
  note: item?.note || "",
  workspaceId: item?.workspaceId || "",
  agentId: item?.agentId || useHub.getState().detections.find((d) => d.installed)?.id || "",
  profileId: item?.profileId || "",
  permissionMode: item?.permissionMode || "ask",
  parameters: { ...item?.parameters },
});
export const taskInbox = {
  listAll: listAllInboxItems,
  list: (state: TaskInboxItem["state"], offset = 0) =>
    call<TaskInboxPage>("task_inbox_list", { state, offset, limit: 50 }),
  get: (id: string) => call<TaskInboxItem>("task_inbox_get", { id }),
  async submit(draft: TaskInboxDraft, projectRequired = false, idempotencyKey: string = uid()) {
    const item = await call<TaskInboxItem>("task_inbox_submit", {
      proposal: { idempotencyKey, draft, projectRequired, requiredParameters: [] },
    });
    await refreshTaskInbox();
    return item;
  },
  async create(
    draft: TaskInboxDraft,
    stage: TaskInboxStage | "auto" = "auto",
    idempotencyKey: string = uid(),
    evidence = "",
    clarificationNote = "",
  ) {
    if (stage === "review" || stage === "done")
      return taskInbox.record(draft, stage, evidence, idempotencyKey);
    let item = await call<TaskInboxItem>("task_inbox_submit", {
      proposal: {
        idempotencyKey,
        draft,
        projectRequired: false,
        requiredParameters: [],
        ...(stage === "clarify"
          ? { clarificationRequired: true, clarificationNote: clarificationNote.trim() }
          : {}),
      },
    });
    if (stage === "running" && item.state !== "started") item = await taskInbox.start(item, draft);
    await refreshTaskInbox();
    return item;
  },
  async record(
    draft: TaskInboxDraft,
    stage: "review" | "done",
    evidence: string,
    idempotencyKey: string = uid(),
  ) {
    const item = await call<TaskInboxItem>("task_inbox_record", {
      proposal: { idempotencyKey, draft, projectRequired: false, requiredParameters: [] },
      stage,
      evidence,
    });
    await refreshTaskInbox();
    return item;
  },
  async action(
    item: TaskInboxItem,
    input: Omit<TaskInboxAction, "id" | "revision" | "commandId"> & { commandId?: string },
  ) {
    const updated = await call<TaskInboxItem>("task_inbox_action", {
      request: {
        ...input,
        id: item.id,
        revision: item.revision,
        runId: item.runId,
        commandId: input.commandId || uid(),
      },
    });
    if (["rework", "stop", "delete"].includes(input.action)) await syncHostProjection();
    await refreshTaskInbox();
    return updated;
  },
  async move(item: TaskInboxItem, stage: TaskInboxStage, beforeId?: string, note?: string) {
    if (!taskInboxCanMove(item, stage)) throw Error("当前任务不能移动到该状态。");
    const current = taskInboxStage(item);
    if (current === stage) return taskInbox.reorder(item, beforeId);
    const place = async (moved: TaskInboxItem) => {
      if (taskInboxStage(moved) !== stage) return moved;
      try {
        return await taskInbox.reorder(moved, beforeId);
      } catch (error) {
        // A short execution can finish while the native start reply is in
        // flight. Its new lifecycle stage takes precedence over board position.
        const latest = await taskInbox.get(moved.id);
        if (taskInboxStage(latest) !== stage) return latest;
        throw error;
      }
    };
    if (stage === "clarify")
      return place(await taskInbox.action(item, { action: "clarify", note }));
    if (stage === "running") {
      const moved =
        current === "review"
          ? await taskInbox.review(item, "changes", note)
          : await taskInbox.start(item, inboxDraft(item));
      return place(moved);
    }
    if (stage === "ready")
      return place(
        await taskInbox.action(item, { action: current === "running" ? "stop" : "ready", note }),
      );
    if (stage === "done") return place(await taskInbox.review(item, "approve", note));
    throw Error("执行结束后任务会自动进入待审核。");
  },
  review(item: TaskInboxItem, verdict: "approve" | "changes", note = "") {
    return taskInbox.action(item, { action: verdict === "approve" ? "accept" : "rework", note });
  },
  reorder(item: TaskInboxItem, beforeId?: string) {
    return taskInbox.action(item, { action: "reorder", beforeId });
  },
  async remove(items: TaskInboxItem[]) {
    for (const item of items) await taskInbox.action(item, { action: "delete" });
  },
  async update(
    item: TaskInboxItem,
    action: "edit" | "dismiss" | "restore" | "delete",
    draft?: TaskInboxDraft,
  ) {
    const updated = await call<TaskInboxItem>("task_inbox_update", {
      id: item.id,
      revision: item.revision,
      action,
      draft,
    });
    await refreshTaskInbox();
    return updated;
  },
  async start(item: TaskInboxItem, draft: TaskInboxDraft) {
    await syncHostProjection();
    const started = await call<TaskInboxItem>("task_inbox_start", {
      id: item.id,
      revision: item.revision,
      draft,
    });
    await syncHostProjection();
    await refreshTaskInbox();
    return started;
  },
  openSession(item: TaskInboxItem) {
    const hub = useHub.getState(),
      session = hub.sessions.find((s) => s.id === item.sessionId);
    if (!session) throw new Error("关联会话已移除，请查看任务记录");
    hub.update({
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
      page: "workbench",
    });
  },
};
