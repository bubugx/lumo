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
  type TaskInboxResource,
  type TaskAutomationSettings,
  type TaskDefaultsSettings,
} from "@lumo/protocol/task-inbox";
import { call, desktop, uid } from "./bridge";
import { syncHostEvents, syncHostProjection, useHub } from "./store";
import type { HostDelivery } from "./host-stream";

import { emptyInboxPage, useTaskInbox } from "./task-inbox-state";
export { emptyInboxPage, useTaskInbox } from "./task-inbox-state";

export const useTaskAutomation = create<{ settings?: TaskAutomationSettings; error: string }>(
  () => ({ error: "" }),
);
export const useTaskDefaults = create<{ settings?: TaskDefaultsSettings; error: string }>(() => ({
  error: "",
}));
let automationVersion = 0;
export function acceptTaskAutomationSettings(settings: TaskAutomationSettings) {
  const current = useTaskAutomation.getState().settings;
  if (current && current.revision > settings.revision) return current;
  automationVersion++;
  useTaskAutomation.setState({ settings, error: "" });
  return settings;
}
export async function refreshTaskAutomation() {
  const version = ++automationVersion;
  try {
    acceptTaskAutomationSettings(await call<TaskAutomationSettings>("task_automation_settings"));
  } catch (error) {
    if (version === automationVersion) useTaskAutomation.setState({ error: String(error) });
  }
}
export async function saveTaskAutomation(settings: TaskAutomationSettings) {
  const saved = await call<TaskAutomationSettings>("task_automation_save", { settings });
  const latest = acceptTaskAutomationSettings(saved);
  await refreshTaskInbox();
  return useTaskAutomation.getState().settings || latest;
}
let defaultsVersion = 0;
export function acceptTaskDefaultsSettings(settings: TaskDefaultsSettings) {
  const current = useTaskDefaults.getState().settings;
  if (current && current.revision > settings.revision) return current;
  defaultsVersion++;
  useTaskDefaults.setState({ settings, error: "" });
  return settings;
}
export async function refreshTaskDefaults() {
  const version = ++defaultsVersion;
  try {
    acceptTaskDefaultsSettings(await call<TaskDefaultsSettings>("task_defaults_settings"));
  } catch (error) {
    if (version === defaultsVersion) useTaskDefaults.setState({ error: String(error) });
  }
}
export async function saveTaskDefaults(settings: TaskDefaultsSettings) {
  const saved = await call<TaskDefaultsSettings>("task_defaults_save", { settings });
  return acceptTaskDefaultsSettings(saved);
}
let refresh: Promise<void> | undefined;
let refreshAgain = false;
let receivedMutation = 0;
const compareItems = (a: TaskInboxItem, b: TaskInboxItem) =>
  (a.order ?? -a.createdAt) - (b.order ?? -b.createdAt) || b.createdAt - a.createdAt;

function applyMutation(item: TaskInboxItem, previous: TaskInboxItem, deleted: boolean) {
  receivedMutation++;
  useTaskInbox.setState(({ page }) => {
    const current = page.items.find((entry) => entry.id === item.id);
    if (current && current.revision > item.revision) return {};
    const items = page.items.filter((entry) => entry.id !== item.id);
    if (!deleted && item.state !== "dismissed") items.push(item);
    const counts = { ...page.counts };
    if (current && (deleted || current.state !== item.state)) {
      counts[current.state] = Math.max(0, counts[current.state] - 1);
    }
    if (!deleted && current?.state !== item.state) {
      if (previous.state === "dismissed") counts.dismissed = Math.max(0, counts.dismissed - 1);
      counts[item.state]++;
    }
    items.sort(compareItems);
    return { page: { ...page, items, total: items.length, counts }, error: "" };
  });
  scheduleRuntimeRefresh();
}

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
  const items = [...collected.values()].sort(compareItems);
  return { items, total: items.length, counts };
}
export function refreshTaskInbox() {
  if (refresh) {
    refreshAgain = true;
    return refresh;
  }
  const mutation = receivedMutation;
  return (refresh ??= listAllInboxItems()
    .then((page) => {
      if (mutation === receivedMutation) useTaskInbox.setState({ page, error: "" });
      else refreshAgain = true;
    })
    .catch((error) => {
      if (mutation === receivedMutation) useTaskInbox.setState({ error: String(error) });
      else refreshAgain = true;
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
const executionEvents = new Set([
  "ready",
  "status",
  "approval",
  "approval_resolved",
  "error",
  "done",
]);
function scheduleRuntimeRefresh() {
  if (runtimeRefresh) return;
  runtimeRefresh = setTimeout(() => {
    runtimeRefresh = undefined;
    void refreshTaskInbox();
  }, 350);
}
export async function initTaskInbox() {
  if (!desktop || initialized) return;
  initialized = true;
  await listen("task-inbox-changed", () => {
    scheduleRuntimeRefresh();
    void refreshTaskAutomation();
    void refreshTaskDefaults();
  });
  // Direct conversation turns publish committed agent receipts on host-event.
  // Streamed output does not change the task lifecycle or need a list query.
  await listen<HostDelivery>("host-event", ({ payload }) => {
    if (executionEvents.has(payload.event.kind)) scheduleRuntimeRefresh();
  });
  await listen<{ kind: string }>("host-record", ({ payload }) => {
    if (
      ["queue.", "session.", "message.", "command."].some((prefix) =>
        payload.kind.startsWith(prefix),
      ) ||
      (payload.kind.startsWith("agent.") && executionEvents.has(payload.kind.slice(6)))
    )
      scheduleRuntimeRefresh();
  });
  await refreshTaskInbox();
  await refreshTaskAutomation();
  await refreshTaskDefaults();
}
export const inboxDraft = (item?: TaskInboxItem): TaskInboxDraft => ({
  automation: item?.automation ? structuredClone(item.automation) : undefined,
  title: item?.title || "",
  instruction: item?.instruction || "",
  note: item?.note || "",
  mentionIds: item?.mentionIds ? [...item.mentionIds] : undefined,
  attachments: item?.attachments ? [...item.attachments] : undefined,
  workspaceId: item?.workspaceId || "",
  workspaceIds: item?.workspaceIds ? [...item.workspaceIds] : undefined,
  workspaceMode: item?.workspaceMode,
  workspacePath: item?.workspacePath || "",
  agentId: item?.agentId || useHub.getState().detections.find((d) => d.installed)?.id || "",
  profileId: item?.profileId || "",
  nativeModel: item?.nativeModel,
  reasoningEffort: item?.reasoningEffort,
  permissionMode: item ? item.permissionMode || "ask" : "default",
  parameters: { ...item?.parameters },
});
export type TaskInboxClient = {
  fromSession(
    sessionId: string,
    draft: TaskInboxDraft,
    linked: boolean,
    idempotencyKey: string,
    messageId?: string,
  ): Promise<TaskInboxItem>;
  resource(
    item: TaskInboxItem,
    resource: Pick<TaskInboxResource, "sessionId" | "key">,
    remove?: boolean,
  ): Promise<TaskInboxItem>;
  listAll(): Promise<TaskInboxPage>;
  list(state: TaskInboxItem["state"], offset?: number): Promise<TaskInboxPage>;
  get(id: string): Promise<TaskInboxItem>;
  submit(
    draft: TaskInboxDraft,
    projectRequired?: boolean,
    idempotencyKey?: string,
  ): Promise<TaskInboxItem>;
  create(
    draft: TaskInboxDraft,
    stage?: TaskInboxStage | "auto",
    idempotencyKey?: string,
    evidence?: string,
    clarificationNote?: string,
  ): Promise<TaskInboxItem>;
  record(
    draft: TaskInboxDraft,
    stage: "review" | "done",
    evidence: string,
    idempotencyKey?: string,
  ): Promise<TaskInboxItem>;
  action(
    item: TaskInboxItem,
    input: Omit<TaskInboxAction, "id" | "revision" | "commandId"> & { commandId?: string },
  ): Promise<TaskInboxItem>;
  move(
    item: TaskInboxItem,
    stage: TaskInboxStage,
    beforeId?: string,
    note?: string,
  ): Promise<TaskInboxItem>;
  review(
    item: TaskInboxItem,
    verdict: "approve" | "changes",
    note?: string,
  ): Promise<TaskInboxItem>;
  reorder(item: TaskInboxItem, beforeId?: string): Promise<TaskInboxItem>;
  remove(items: TaskInboxItem[]): Promise<void>;
  update(
    item: TaskInboxItem,
    action: "edit" | "ready" | "dismiss" | "restore" | "delete" | "policy",
    draft?: TaskInboxDraft,
  ): Promise<TaskInboxItem>;
  start(item: TaskInboxItem, draft: TaskInboxDraft): Promise<TaskInboxItem>;
  openSession(item: TaskInboxItem): void;
};
export function createTaskInboxClient(backend: {
  request: <T>(method: string, args?: Record<string, unknown>) => Promise<T>;
  refresh?: () => Promise<unknown>;
  synchronize?: () => Promise<unknown>;
  synchronizeEvents?: () => Promise<unknown>;
  applyMutation?: (item: TaskInboxItem, previous: TaskInboxItem, deleted: boolean) => void;
  listAll?: () => Promise<TaskInboxPage>;
  draft?: (item?: TaskInboxItem) => TaskInboxDraft;
  openSession?: (item: TaskInboxItem) => void;
}): TaskInboxClient {
  const invoke = backend.request;
  const refresh = backend.refresh || (() => Promise.resolve());
  const synchronize = backend.synchronize || (() => Promise.resolve());
  const draftFor = backend.draft || inboxDraft;
  const api: TaskInboxClient = {
    async fromSession(
      sessionId: string,
      draft: TaskInboxDraft,
      linked: boolean,
      idempotencyKey: string,
      messageId?: string,
    ) {
      await synchronize();
      const item = await invoke<TaskInboxItem>("task_inbox_from_session", {
        sessionId,
        messageId,
        linked,
        proposal: { idempotencyKey, draft, projectRequired: false, requiredParameters: [] },
      });
      await refresh();
      return item;
    },
    async resource(
      item: TaskInboxItem,
      resource: Pick<TaskInboxResource, "sessionId" | "key">,
      remove = false,
    ) {
      const updated = await invoke<TaskInboxItem>("task_inbox_resource", {
        id: item.id,
        revision: item.revision,
        sessionId: resource.sessionId,
        key: resource.key,
        remove,
      });
      await refresh();
      return updated;
    },
    listAll: backend.listAll || listAllInboxItems,
    list: (state: TaskInboxItem["state"], offset = 0) =>
      invoke<TaskInboxPage>("task_inbox_list", { state, offset, limit: 50 }),
    get: (id: string) => invoke<TaskInboxItem>("task_inbox_get", { id }),
    async submit(draft: TaskInboxDraft, projectRequired = false, idempotencyKey: string = uid()) {
      const item = await invoke<TaskInboxItem>("task_inbox_submit", {
        proposal: { idempotencyKey, draft, projectRequired, requiredParameters: [] },
      });
      await refresh();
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
        return api.record(draft, stage, evidence, idempotencyKey);
      let item = await invoke<TaskInboxItem>("task_inbox_submit", {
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
      if (stage === "running" && item.state !== "started")
        item = await api.start(item, draftFor(item));
      await refresh();
      return item;
    },
    async record(
      draft: TaskInboxDraft,
      stage: "review" | "done",
      evidence: string,
      idempotencyKey: string = uid(),
    ) {
      const item = await invoke<TaskInboxItem>("task_inbox_record", {
        proposal: { idempotencyKey, draft, projectRequired: false, requiredParameters: [] },
        stage,
        evidence,
      });
      await refresh();
      return item;
    },
    async action(
      item: TaskInboxItem,
      input: Omit<TaskInboxAction, "id" | "revision" | "commandId"> & { commandId?: string },
    ) {
      if (input.action === "link-session") await synchronize();
      const updated = await invoke<TaskInboxItem>("task_inbox_action", {
        request: {
          ...input,
          id: item.id,
          revision: item.revision,
          runId: item.runId,
          commandId: input.commandId || uid(),
        },
      });
      if (["rework", "stop", "link-session"].includes(input.action)) await synchronize();
      if (["accept", "rework", "delete"].includes(input.action) && backend.applyMutation) {
        const deleted = input.action === "delete";
        backend.applyMutation(updated, item, deleted);
        if (deleted && updated.sessionId && backend.synchronizeEvents)
          void backend.synchronizeEvents().catch(() => {});
        return updated;
      }
      if (input.action === "delete") await synchronize();
      await refresh();
      return updated;
    },
    async move(item: TaskInboxItem, stage: TaskInboxStage, beforeId?: string, note?: string) {
      if (!taskInboxCanMove(item, stage)) throw Error("当前任务不能移动到该状态。");
      const current = taskInboxStage(item);
      if (current === stage) return api.reorder(item, beforeId);
      const place = async (moved: TaskInboxItem) => {
        if (taskInboxStage(moved) !== stage) return moved;
        try {
          return await api.reorder(moved, beforeId);
        } catch (error) {
          // A short execution can finish while the native start reply is in
          // flight. Its new lifecycle stage takes precedence over board position.
          const latest = await api.get(moved.id);
          if (taskInboxStage(latest) !== stage) return latest;
          throw error;
        }
      };
      if (stage === "clarify") return place(await api.action(item, { action: "clarify", note }));
      if (stage === "running") {
        let full = await api.get(item.id);
        if (current === "clarify") full = await api.action(full, { action: "ready" });
        const moved =
          current === "review"
            ? await api.review(item, "changes", note)
            : await api.start(full, draftFor(full));
        return place(moved);
      }
      if (stage === "ready")
        return place(
          await api.action(item, { action: current === "running" ? "stop" : "ready", note }),
        );
      if (stage === "done") return place(await api.review(item, "approve", note));
      throw Error("执行结束后任务会自动进入待审核。");
    },
    review(item: TaskInboxItem, verdict: "approve" | "changes", note = "") {
      return api.action(item, { action: verdict === "approve" ? "accept" : "rework", note });
    },
    reorder(item: TaskInboxItem, beforeId?: string) {
      return api.action(item, { action: "reorder", beforeId });
    },
    async remove(items: TaskInboxItem[]) {
      for (const item of items) await api.action(item, { action: "delete" });
    },
    async update(
      item: TaskInboxItem,
      action: "edit" | "ready" | "dismiss" | "restore" | "delete" | "policy",
      draft?: TaskInboxDraft,
    ) {
      const updated = await invoke<TaskInboxItem>("task_inbox_update", {
        id: item.id,
        revision: item.revision,
        action,
        draft,
      });
      if (backend.applyMutation) backend.applyMutation(updated, item, action === "delete");
      else await refresh();
      return updated;
    },
    async start(item: TaskInboxItem, draft: TaskInboxDraft) {
      await synchronize();
      const started = await invoke<TaskInboxItem>("task_inbox_start", {
        id: item.id,
        revision: item.revision,
        draft,
      });
      await synchronize();
      await refresh();
      return started;
    },
    openSession(item: TaskInboxItem) {
      if (backend.openSession) {
        backend.openSession(item);
        return;
      }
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

  return api;
}
export const taskInbox = createTaskInboxClient({
  request: call,
  refresh: refreshTaskInbox,
  synchronize: syncHostProjection,
  synchronizeEvents: () => syncHostEvents(),
  applyMutation,
});

export function requestSessionTask(
  sessionId: string,
  messageId?: string,
  returnFocus?: HTMLElement | null,
) {
  window.dispatchEvent(
    new CustomEvent("lumo:session-task", { detail: { sessionId, messageId, returnFocus } }),
  );
}
