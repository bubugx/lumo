import type { RemoteSessionIndex, RemoteSessionSummary } from "@lumo/protocol/remote-types";
import type { Session } from "./types";
import { sessionActivity, sessionBusy, sessionModeBlockReason, sessionResult } from "./sessions";

const summaries = new WeakMap<Session, RemoteSessionSummary>();
const indexCache = new WeakMap<Session[], { items: RemoteSessionSummary[]; version: string }>();
export function computerExecutionToken(session: Session) {
  if (!sessionBusy(session)) return "";
  if (session.teamRun?.id) return `team:${session.teamRun.id}`;
  const running = [...session.messages]
    .reverse()
    .find(
      (message) =>
        message.role === "assistant" &&
        !message.segmentClosed &&
        ["thinking", "approval"].includes(message.status || ""),
    );
  return running?.runId || running?.id || session.messages.at(-1)?.id || "";
}
export function computerSessionSummaries(sessions: Session[]) {
  return sessions.flatMap((session) => {
    if (session.skydive) return [];
    const cached = summaries.get(session);
    if (cached) return cached;
    const busy = sessionBusy(session);
    const item: RemoteSessionSummary = {
      id: session.id,
      kind: session.kind,
      inboxId: session.inboxId,
      lumoDelegation: session.lumoDelegation,
      name: session.name,
      workspaceId: session.workspaceId,
      agentId: session.agentId,
      providerInstanceId: session.providerInstanceId,
      nativeModel: session.nativeModel,
      profileId: session.profileId,
      mode: session.mode,
      modeLocked: !!sessionModeBlockReason(session),
      status: session.status,
      busy,
      created: session.created,
      ...sessionActivity(session, session.messages, busy),
      result: sessionResult(session),
      pinnedAt: session.pinnedAt,
      archivedAt: session.archivedAt,
      scheduleId: session.scheduleId,
      roleIds: session.roleIds,
      permissionMode: session.permissionMode,
      messageTotal: session.messages.length,
      queueCount: session.queuedMessages?.length || 0,
      queuePaused: session.queuePaused,
      deviceTask: session.deviceTask
        ? { id: session.deviceTask.id, error: session.deviceTask.error }
        : undefined,
    };
    // Pending approval details stay in the selected conversation, not the navigation index.
    if (session.messages.some((message) => message.status === "approval" && message.approval))
      item.status = "approval";
    summaries.set(session, item);
    return item;
  });
}

export function computerIndexVersion(items: RemoteSessionSummary[]) {
  let hash = 2166136261;
  const signature = JSON.stringify(items);
  for (let i = 0; i < signature.length; i++)
    hash = Math.imul(hash ^ signature.charCodeAt(i), 16777619);
  return `${items.length}:${hash >>> 0}`;
}

export function computerSessionIndex(
  sessions: Session[],
  offset: unknown = 0,
  limit: unknown = 100,
): RemoteSessionIndex {
  if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > 1_000_000)
    throw Error("会话分页位置无效");
  if (!Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 100)
    throw Error("会话分页大小无效");
  // Remote snapshots ask for the first page on every streamed update. The
  // store replaces the sessions array when a session changes, so the array
  // identity is a safe invalidation key and avoids re-hashing unchanged lists.
  const cached = indexCache.get(sessions);
  const items = cached?.items || computerSessionSummaries(sessions);
  const version = cached?.version || computerIndexVersion(items);
  if (!cached) indexCache.set(sessions, { items, version });
  return {
    items: items.slice(Number(offset), Number(offset) + Number(limit)),
    total: items.length,
    version,
  };
}
