import { create } from "zustand";
import { call, desktop } from "./bridge";
import type { LumoWork } from "@lumo/protocol/lumo";
import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import type { Session } from "./types";

export const useLumoReceipts = create<{
  byParent: Record<string, LumoWork[]>;
  legacyScheduleCreations: Record<string, Record<string, number>>;
}>(() => ({
  byParent: {},
  legacyScheduleCreations: {},
}));

const watchers = new Map<string, { references: number; dispose: () => void }>();

// The sidebar and active conversation share one poller, including while navigating away.
export function watchLumoWork(parentId: string) {
  if (!desktop || !parentId) return;
  const existing = watchers.get(parentId);
  if (existing) {
    existing.references++;
    return releaseWatcher(parentId, existing);
  }
  let disposed = false;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hidden = () => typeof document !== "undefined" && document.hidden;
  const refresh = async () => {
    if (disposed || busy || hidden()) return;
    busy = true;
    try {
      const page = await call<{
        items: LumoWork[];
        legacyScheduleCreations?: Record<string, number>;
      }>("lumo_work_list", { parentId });
      if (!disposed) {
        const rows = page.items.map((item) => ({
          ...item,
          taskId: item.kind === "task" && item.status !== "deleted" ? item.id : undefined,
        }));
        const current = useLumoReceipts.getState();
        const scheduleCreations =
          page.legacyScheduleCreations ?? current.legacyScheduleCreations[parentId] ?? {};
        if (
          JSON.stringify(current.byParent[parentId]) !== JSON.stringify(rows) ||
          JSON.stringify(current.legacyScheduleCreations[parentId]) !==
            JSON.stringify(scheduleCreations)
        )
          useLumoReceipts.setState((state) => ({
            byParent: { ...state.byParent, [parentId]: rows },
            legacyScheduleCreations: {
              ...state.legacyScheduleCreations,
              [parentId]: scheduleCreations,
            },
          }));
      }
    } catch {
      /* Session events remain available during a reconnect; keep the last receipt. */
    } finally {
      busy = false;
      if (!disposed && !hidden()) timer = setTimeout(() => void refresh(), 2000);
    }
  };
  const onVisibilityChange = () => {
    clearTimeout(timer);
    void refresh();
  };
  void refresh();
  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", onVisibilityChange);
  const watcher = {
    references: 1,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", onVisibilityChange);
    },
  };
  watchers.set(parentId, watcher);
  return releaseWatcher(parentId, watcher);
}

function releaseWatcher(parentId: string, watcher: { references: number; dispose: () => void }) {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--watcher.references > 0) return;
    watcher.dispose();
    watchers.delete(parentId);
  };
}

export function lumoWork(
  parentId: string,
  sessions: Session[],
  tasks: TaskInboxItem[],
  receipts: LumoWork[] = [],
): LumoWork[] {
  const children = sessions.filter((s) => s.lumoDelegation?.parentSessionId === parentId);
  const linked = new Map(
    receipts.filter((work) => work.kind === "task").map((work) => [work.id, work]),
  );
  const result: LumoWork[] = tasks
    .filter(
      (t) => t.state !== "dismissed" && (t.source.id === `lumo:${parentId}` || linked.has(t.id)),
    )
    .map((t) => {
      const child = sessions.find((s) => s.id === t.sessionId);
      let evidence: {
        runId?: string;
        reason?: string;
        requestedRole?: { id: string; name?: string; version?: number };
      } = {};
      try {
        evidence = JSON.parse(t.source.evidence || "{}");
      } catch {
        /* Older tasks have a plain-text source. */
      }
      const specified = t.automation?.roleMode === "specified" ? t.automation.roleId : undefined;
      const requestedRole =
        specified && evidence?.requestedRole?.id === specified ? evidence.requestedRole : undefined;
      return {
        id: t.id,
        kind: "task",
        title: t.title,
        sessionId: t.sessionId,
        taskId: t.id,
        sourceRunId:
          child?.lumoDelegation?.sourceRunId || evidence?.runId || linked.get(t.id)?.sourceRunId,
        stage: taskInboxStage(t),
        revision: t.revision,
        archived: !!t.management?.archivedAt,
        updatedAt: t.updatedAt,
        waiting: t.executionWaiting,
        status: t.controlPending
          ? "stopping"
          : t.executionWaiting
            ? "approval"
            : t.executionStatus ||
              (t.management?.error ? "failed" : t.state === "pending" ? "queued" : "idle"),
        agentId: child?.agentId || t.agentId,
        roleId: t.management?.role?.id || child?.lumoDelegation?.roleId || specified,
        roleName: t.management?.role?.name || requestedRole?.name,
        roleVersion: t.management?.role?.version ?? requestedRole?.version,
        workspaceId: t.workspaceId,
        workspaceIds: t.workspaceIds,
        reason: child?.lumoDelegation?.reason || evidence?.reason,
      };
    });
  const shownSessions = new Set(result.map((item) => item.sessionId));
  const shownTasks = new Set(result.map((item) => item.id));
  for (const child of children.toSorted(
    (a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt),
  )) {
    if (shownSessions.has(child.id) || (child.inboxId && shownTasks.has(child.inboxId))) continue;
    if (child.inboxId) shownTasks.add(child.inboxId);
    result.push({
      id: child.inboxId || child.id,
      kind: child.lumoDelegation!.kind,
      teamId: child.lumoDelegation?.teamId,
      title: child.name,
      sessionId: child.id,
      taskId: child.inboxId,
      sourceRunId: child.lumoDelegation?.sourceRunId,
      status: ["approval", "thinking"].includes(child.status)
        ? child.status
        : !!child.queuedMessages?.length || child.messages.some((m) => m.queuePending)
          ? child.queuePaused
            ? "paused"
            : "queued"
          : child.status,
      agentId: child.agentId,
      roleId: child.lumoDelegation?.roleId,
      workspaceId: child.workspaceId,
      workspaceIds: child.workspaceIds,
      reason: child.lumoDelegation?.reason,
      hasReply: child.messages.some(
        (message) => message.role === "assistant" && message.blocks.length > 0,
      ),
      updatedAt: child.messages.reduce(
        (latest, message) => Math.max(latest, message.time),
        child.created,
      ),
    });
  }
  for (const receipt of receipts) {
    const index = result.findIndex(
      (item) =>
        item.id === receipt.id ||
        (item.kind === receipt.kind && receipt.sessionId && item.sessionId === receipt.sessionId),
    );
    if (index < 0) result.push(receipt);
    else if (receipt.status === "deleted") result[index] = receipt;
    else {
      const current = result[index];
      // The inbox updates from host events. A cached poll at the same revision
      // can predate a new execution receipt, even though no task edit occurred.
      if (current.revision !== undefined && current.revision >= (receipt.revision ?? 0)) continue;
      const sameRole = receipt.roleId === current.roleId;
      result[index] = {
        ...current,
        ...receipt,
        sourceRunId: receipt.sourceRunId || current.sourceRunId,
        roleName: receipt.roleName ?? (sameRole ? current.roleName : undefined),
        roleVersion: receipt.roleVersion ?? (sameRole ? current.roleVersion : undefined),
        workspaceIds: receipt.workspaceIds ?? current.workspaceIds,
        reason: receipt.reason || current.reason,
        hasReply: receipt.hasReply ?? current.hasReply,
        updatedAt: receipt.updatedAt ?? current.updatedAt,
      };
    }
  }
  return result;
}
