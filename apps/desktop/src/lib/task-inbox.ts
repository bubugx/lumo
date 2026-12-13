import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { TaskInboxDraft, TaskInboxItem, TaskInboxPage } from "@lumo/protocol/task-inbox";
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
export function refreshTaskInbox() {
  if (refresh) {
    refreshAgain = true;
    return refresh;
  }
  return (refresh ??= call<TaskInboxPage>("task_inbox_list", { limit: 50 })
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
    if (!payload.kind.startsWith("queue.") || runtimeRefresh) return;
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
  async update(
    item: TaskInboxItem,
    action: "edit" | "dismiss" | "restore",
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
