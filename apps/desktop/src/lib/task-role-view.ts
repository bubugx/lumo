import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { computerObjectId, computerReference } from "./computer-identity";
import { isComputerSessionExecution } from "./computer-tasks";
import { LUMO_MENTION } from "./lumo-guide";
import { fixedConversationRoleId } from "./role-mode";
import type { RoleRecordsState } from "./role-records";
import type { Message, Session } from "./types";

export type RoleWorkGroup = "attention" | "running" | "waiting" | "history";
export type RoleTaskScope = { roleId: string; roleName?: string };
export type RoleConversationWork = RoleTaskScope & {
  id: string;
  session: Session;
  source: "mention" | "fixed" | "collaboration" | "concierge";
  messageId?: string;
  queuedMessageId?: string;
  title: string;
  status: string;
  group: RoleWorkGroup;
  updatedAt: number;
  detail?: string;
};

/** The execution owner and configured next role are different facts. Prefer the saved
 * execution assignment once a task has run. Unaccepted team work has no AI role. */
export function roleForInboxEntry(item: TaskInboxItem): RoleTaskScope | undefined {
  const actual = item.management?.role;
  const roleId =
    actual?.id ||
    (item.state === "pending" && item.automation?.roleMode === "specified"
      ? item.automation.roleId
      : undefined);
  if (!roleId) return;
  const deviceId = computerReference(item.id)?.deviceId;
  return {
    roleId: deviceId && !computerReference(roleId) ? computerObjectId(deviceId, roleId) : roleId,
    roleName: actual?.id ? actual.name : undefined,
  };
}

function roleMessageStatus(message: Message) {
  if (message.status === "approval" && !message.segmentClosed)
    return message.approval?.question ? "question" : "permission";
  return message.status === "thinking"
    ? message.agentReadyAt || message.agentFirstOutputAt || message.agentVisibleProgressAt
      ? "running"
      : "preparing"
    : message.status || "history";
}

function requestTitle(message: Message | undefined, session: Session) {
  for (const block of message?.blocks || []) {
    if (block.type !== "text" || block.textReference) continue;
    const heading = block.text.trim().split(/\r?\n/, 1)[0];
    if (heading) return heading.slice(0, 120);
  }
  return session.name;
}

function queuedRoleWork(
  session: Session,
  transcript: ReadonlyMap<string, Message>,
  fixedRoleId: string | undefined,
) {
  if (
    session.mode !== "single" ||
    session.kind === "lumo" ||
    session.lumoDelegation ||
    session.deviceTask ||
    computerReference(session.id)
  )
    return [];
  const pending = new Map<string, Message>();
  for (const message of session.queuedMessages || []) {
    const previous = pending.get(message.id);
    if (
      !previous ||
      (message.hostQueued && !previous.hostQueued) ||
      (!!message.hostQueued === !!previous.hostQueued &&
        (message.queueRevision ?? 0) >= (previous.queueRevision ?? 0))
    )
      pending.set(message.id, message);
  }
  const rows: RoleConversationWork[] = [];
  for (const message of pending.values()) {
    if (
      message.role !== "user" ||
      message.queuePending ||
      message.teamRequested ||
      message.mentionIds?.includes(LUMO_MENTION) ||
      (message.directRoleIds?.length && message.directRoleIds.length !== 1)
    )
      continue;
    const roleId = message.directRoleIds?.[0] || fixedRoleId;
    if (!roleId) continue;
    const promoted = transcript.get(message.id);
    if (
      promoted &&
      (!message.hostQueued || (message.queueRevision ?? 0) <= (promoted.queueRevision ?? 0))
    )
      continue;
    rows.push({
      id: JSON.stringify([session.id, message.id, roleId]),
      session,
      source: fixedRoleId === roleId ? "fixed" : "mention",
      roleId,
      queuedMessageId: message.id,
      title: requestTitle(message, session),
      status: session.queuePaused
        ? "queue-paused"
        : message.queuePreparing
          ? "preparing"
          : "queued",
      group: "waiting",
      updatedAt: message.time,
    });
  }
  return rows;
}

/** Task-owned sessions already appear in the task view. A task linked to a standalone
 * chat only accounts for the specific run and role shown on the task itself. */
export function roleConversationWork(
  sessions: readonly Session[],
  items: readonly TaskInboxItem[],
  roleRecords?: RoleRecordsState,
): RoleConversationWork[] {
  const linkedRuns = new Set<string>();
  for (const item of items) {
    if (
      item.state === "dismissed" ||
      item.management?.archivedAt ||
      !item.executionLinked ||
      !item.sessionId ||
      !item.runId ||
      isComputerSessionExecution(item)
    )
      continue;
    const assignment = roleForInboxEntry(item);
    if (assignment) linkedRuns.add(JSON.stringify([item.sessionId, item.runId, assignment.roleId]));
  }
  const executions: RoleConversationWork[] = [];
  for (const session of sessions) {
    if (session.archivedAt || session.inboxId || computerReference(session.id)) continue;
    const fixedRoleId = fixedConversationRoleId(session, roleRecords);
    const run = session.teamRun;
    const messages = new Map(session.messages.map((message) => [message.id, message]));
    const queued = queuedRoleWork(session, messages, fixedRoleId);
    const queuedIds = new Set(queued.map((row) => row.id));
    executions.push(...queued);
    for (const task of run?.tasks || []) {
      if (task.status === "superseded") continue;
      const reply = task.messageId ? messages.get(task.messageId) : undefined;
      const action = reply?.approval && reply.status === "approval" && !reply.segmentClosed;
      const status = action
        ? roleMessageStatus(reply)
        : task.status === "running" &&
            !reply?.agentReadyAt &&
            !reply?.agentFirstOutputAt &&
            !reply?.agentVisibleProgressAt
          ? "preparing"
          : task.status;
      const group =
        action || status === "error"
          ? "attention"
          : status === "running"
            ? "running"
            : status === "pending" || status === "preparing"
              ? "waiting"
              : "history";
      executions.push({
        id: JSON.stringify([session.id, run?.id, task.id]),
        session,
        source: "collaboration",
        messageId: reply?.id,
        roleId: task.roleId,
        roleName: reply?.name,
        title: task.title,
        status,
        group,
        detail: task.waitingReason,
        updatedAt:
          reply?.finishedAt || reply?.agentVisibleProgressAt || reply?.time || session.created,
      });
    }
    const runs = new Map<string, { reply: Message; roleId: string }>();
    for (const reply of session.messages) {
      if (!reply.roleId || reply.role !== "assistant" || reply.teamRunId) continue;
      const runKey = JSON.stringify([session.id, reply.runId || reply.id, reply.roleId]);
      if (!linkedRuns.has(runKey)) runs.set(runKey, { reply, roleId: reply.roleId });
    }
    const origins = new Set<string>();
    for (const [runKey, { reply, roleId }] of runs) {
      const request = messages.get(reply.roleExecution?.userMessageId || "");
      const original = request?.role === "user" ? request : undefined;
      const originalKey = original && JSON.stringify([session.id, original.id, roleId]);
      // A retried turn keeps its user message until queue.turn replaces the old reply.
      if (originalKey && queuedIds.has(originalKey)) continue;
      const id = originalKey && !origins.has(originalKey) ? originalKey : runKey;
      if (originalKey) origins.add(originalKey);
      const status = roleMessageStatus(reply);
      const group =
        status === "question" || status === "permission" || status === "error"
          ? "attention"
          : status === "running"
            ? "running"
            : status === "preparing"
              ? "waiting"
              : "history";
      executions.push({
        id,
        session,
        source: fixedRoleId === roleId ? "fixed" : session.lumoDelegation ? "concierge" : "mention",
        messageId: reply.id,
        roleId,
        roleName: reply.name,
        title: requestTitle(original, session),
        status,
        group,
        updatedAt: reply.finishedAt || reply.agentVisibleProgressAt || reply.time,
      });
    }
  }
  return executions;
}
