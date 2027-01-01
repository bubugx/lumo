import { create } from "zustand";
import { t } from "./i18n";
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
import { syncHostEvents, syncHostProjection, syncTaskConfiguration, useHub } from "./store";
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
let reloadPage = false;
let receivedMutation = 0;
const changedSessions = new Set<string>();
const changedTasks = new Set<string>();
export const compareTaskInboxOrder = (a: TaskInboxItem, b: TaskInboxItem) =>
  (a.order ?? -a.createdAt) - (b.order ?? -b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function applyTaskInboxMutation(
  page: TaskInboxPage,
  item: TaskInboxItem,
  previous: TaskInboxItem,
  deleted: boolean,
) {
  const current = page.items.find((entry) => entry.id === item.id);
  // Execution can advance without changing the task revision. If a committed
  // read already saw this revision, keep its projection over the older reply.
  if (current && (deleted ? current.revision > item.revision : current.revision >= item.revision))
    return page;
  const items = page.items.filter((entry) => entry.id !== item.id);
  if (!deleted && item.state !== "dismissed") items.push(item);
  const counts = { ...page.counts };
  if (current && (deleted || current.state !== item.state))
    counts[current.state] = Math.max(0, counts[current.state] - 1);
  if (!deleted && current?.state !== item.state) {
    if (previous.state === "dismissed") counts.dismissed = Math.max(0, counts.dismissed - 1);
    counts[item.state]++;
  }
  items.sort(compareTaskInboxOrder);
  return { ...page, items, total: items.length, counts };
}

function applyMutation(item: TaskInboxItem, previous: TaskInboxItem, deleted: boolean) {
  const { page } = useTaskInbox.getState();
  const updated = applyTaskInboxMutation(page, item, previous, deleted);
  if (updated === page) return;
  receivedMutation++;
  useTaskInbox.setState({ page: updated, error: "" });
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
  const items = [...collected.values()].sort(compareTaskInboxOrder);
  return { items, total: items.length, counts };
}
export function refreshTaskInbox() {
  reloadPage = true;
  return flushTaskChanges();
}

function sameExecution(a: TaskInboxItem, b: TaskInboxItem) {
  return (
    a.revision === b.revision &&
    a.order === b.order &&
    a.runId === b.runId &&
    a.stage === b.stage &&
    a.executionStatus === b.executionStatus &&
    a.executionWaiting === b.executionWaiting &&
    a.executionLinked === b.executionLinked &&
    a.executionSessionMissing === b.executionSessionMissing &&
    a.controlPending === b.controlPending &&
    a.notesUpdatedAt === b.notesUpdatedAt &&
    a.management?.waitingSuspended === b.management?.waitingSuspended &&
    a.management?.waitingReason === b.management?.waitingReason &&
    a.management?.nextRole?.id === b.management?.nextRole?.id &&
    a.management?.nextRole?.version === b.management?.nextRole?.version &&
    a.management?.checkpointRun === b.management?.checkpointRun &&
    a.management?.checkpointError === b.management?.checkpointError &&
    a.management?.workspace?.retainedCommit === b.management?.workspace?.retainedCommit &&
    a.management?.notificationError === b.management?.notificationError
  );
}

async function refreshTaskItems(sessions: ReadonlySet<string>, tasks: ReadonlySet<string>) {
  const mutation = receivedMutation;
  const { page } = useTaskInbox.getState();
  const linked = page.items.filter(
    (item) => tasks.has(item.id) || (item.sessionId && sessions.has(item.sessionId)),
  );
  if (!linked.length) return;
  const linkedIds = new Set(linked.map((item) => item.id));
  const affected = page.items.filter(
    (item) =>
      linkedIds.has(item.id) || item.automation?.dependencies.some((id) => linkedIds.has(id)),
  );
  const updated = await Promise.all(
    affected.map((item) => call<TaskInboxItem>("task_inbox_get", { id: item.id, compact: true })),
  );
  if (mutation !== receivedMutation) {
    for (const session of sessions) changedSessions.add(session);
    for (const id of tasks) changedTasks.add(id);
    return;
  }
  const byId = new Map(updated.map((item) => [item.id, item]));
  const latest = useTaskInbox.getState().page;
  const counts = { ...latest.counts };
  const items = latest.items.map((item) => {
    const next = byId.get(item.id);
    if (!next || next.revision < item.revision || sameExecution(item, next)) return item;
    if (item.state !== next.state) {
      counts[item.state] = Math.max(0, counts[item.state] - 1);
      counts[next.state]++;
    }
    return next;
  });
  if (items.some((item, index) => item !== latest.items[index])) {
    items.sort(compareTaskInboxOrder);
    useTaskInbox.setState({ page: { ...latest, items, counts }, error: "" });
  }
}

function flushTaskChanges() {
  // A microtask batches a burst of receipts. One reader owns the cache, and
  // events arriving during a read are consumed before its callers complete.
  return (refresh ??= Promise.resolve().then(async () => {
    try {
      while (reloadPage || changedSessions.size || changedTasks.size) {
        const all = reloadPage;
        const sessions = new Set(changedSessions);
        const tasks = new Set(changedTasks);
        reloadPage = false;
        changedSessions.clear();
        changedTasks.clear();
        const mutation = receivedMutation;
        try {
          if (!all) {
            await refreshTaskItems(sessions, tasks);
          } else {
            const page = await listAllInboxItems();
            if (mutation === receivedMutation) useTaskInbox.setState({ page, error: "" });
            else reloadPage = true;
          }
        } catch (error) {
          if (!all || mutation !== receivedMutation) reloadPage = true;
          else useTaskInbox.setState({ error: String(error) });
        }
      }
    } finally {
      refresh = undefined;
    }
  }));
}

let initialized = false;
const executionEvents = new Set(["approval", "approval_resolved", "done"]);
const queueEvents = new Set([
  "queue.enqueued",
  "queue.turn",
  "queue.updated",
  "queue.finished",
  "queue.removed",
]);
function taskSessionChanged(sessionId: string) {
  if (!sessionId) return;
  changedSessions.add(sessionId);
  void flushTaskChanges();
}
export async function initTaskInbox() {
  if (!desktop || initialized) return;
  initialized = true;
  await Promise.all([
    listen("task-inbox-changed", () => void refreshTaskInbox()),
    listen("task-automation-settings-changed", () => void refreshTaskAutomation()),
    listen("task-defaults-settings-changed", () => void refreshTaskDefaults()),
    listen<string>("task-inbox-item-changed", ({ payload }) => {
      changedTasks.add(payload);
      void flushTaskChanges();
    }),
    listen<string>("task-inbox-session-changed", ({ payload }) => taskSessionChanged(payload)),
    listen<HostDelivery>("host-event", ({ payload }) => {
      if (executionEvents.has(payload.event.kind)) taskSessionChanged(payload.event.sessionId);
    }),
    listen<{ kind: string; sessionId: string }>("host-record", ({ payload }) => {
      if (
        queueEvents.has(payload.kind) ||
        (payload.kind.startsWith("agent.") && executionEvents.has(payload.kind.slice(6)))
      )
        taskSessionChanged(payload.sessionId);
    }),
  ]);
  await refreshTaskInbox();
  await refreshTaskAutomation();
  await refreshTaskDefaults();
}
export const inboxDraft = (item?: TaskInboxItem): TaskInboxDraft => ({
  automation: item?.automation ? structuredClone(item.automation) : undefined,
  manualDispatch: item?.manualDispatch || undefined,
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
  synchronizeConfiguration?: () => Promise<unknown> | undefined;
  supportsPlacement?: () => boolean;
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
      const schedules = ["rework", "continue-session", "reassign-role"].includes(input.action);
      if (input.action === "link-session") await synchronize();
      if (input.action === "continue-session" || input.action === "reassign-role")
        await backend.synchronizeConfiguration?.();
      const updated = await invoke<TaskInboxItem>("task_inbox_action", {
        request: {
          ...input,
          id: item.id,
          revision: item.revision,
          runId: item.runId,
          commandId: input.commandId || uid(),
        },
      });
      if (
        [
          "accept",
          "rework",
          "continue-session",
          "reassign-role",
          "delete",
          "mark-review",
          "mark-done",
          "clarify",
          "ready",
          "stop",
          "reorder",
        ].includes(input.action) &&
        backend.applyMutation
      ) {
        const deleted = input.action === "delete";
        backend.applyMutation(updated, item, deleted);
        if (
          (schedules || input.action === "stop" || (deleted && updated.sessionId)) &&
          backend.synchronizeEvents
        )
          void backend.synchronizeEvents().catch(() => {});
        if (updated.orderRebased) await refresh();
        return updated;
      }
      if (schedules || ["stop", "link-session", "delete"].includes(input.action))
        await synchronize();
      await refresh();
      return updated;
    },
    async move(item: TaskInboxItem, stage: TaskInboxStage, beforeId?: string, note?: string) {
      if (!taskInboxCanMove(item, stage))
        throw Error(t("当前任务不能移动到该状态。", "This task cannot move to that stage."));
      const current = taskInboxStage(item);
      if (current === stage) return api.reorder(item, beforeId);
      if (current === "ready" && (stage === "review" || stage === "done"))
        return api.action(item, {
          action: stage === "review" ? "mark-review" : "mark-done",
          beforeId,
          note,
        });
      const transition = {
        clarify: "clarify",
        ready: current === "running" ? "stop" : "ready",
        done: "accept",
        review: undefined,
        running: undefined,
      } as const;
      const action = transition[stage];
      if (action && backend.supportsPlacement?.() !== false)
        return api.action(item, { action, place: true, beforeId, note });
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
      if (action) return place(await api.action(item, { action, note }));
      if (stage === "running") {
        if (current === "review") return place(await api.review(item, "changes", note));
        let full = await api.get(item.id);
        if (current === "clarify") full = await api.action(full, { action: "ready" });
        return place(await api.start(full, draftFor(full)));
      }
      throw Error(
        t(
          "执行结束后任务会自动进入待审核。",
          "This task moves to In review automatically when the run finishes.",
        ),
      );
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
      const configuration = backend.synchronizeConfiguration?.();
      if (configuration) await configuration;
      const started = await invoke<TaskInboxItem>("task_inbox_start", {
        id: item.id,
        revision: item.revision,
        draft,
      });
      backend.applyMutation?.(started, item, false);
      // Session creation is a durable structural delta. The conversation can
      // catch up through the event stream without checkpointing all chats.
      if (backend.synchronizeEvents) void backend.synchronizeEvents().catch(() => {});
      if (!backend.applyMutation) await refresh();
      return started;
    },
    openSession(item: TaskInboxItem) {
      if (backend.openSession) {
        backend.openSession(item);
        return;
      }
      const hub = useHub.getState(),
        session = hub.sessions.find((s) => s.id === item.sessionId);
      if (!session)
        throw new Error(
          t(
            "关联会话已移除，请查看任务记录",
            "The linked chat was removed. View the task history.",
          ),
        );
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
  synchronizeConfiguration: desktop ? () => syncTaskConfiguration() : undefined,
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
