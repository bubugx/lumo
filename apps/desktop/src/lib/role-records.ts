import type { Role, Session, TeamTask } from "./types";

export type RoleMemoryScope = { kind: "global" } | { kind: "project"; workspaceId: string };
export interface RoleMemorySource {
  sessionId: string;
  taskId?: string;
  teamRunId?: string;
  messageId?: string;
  title: string;
  createdAt: number;
  reviewSnapshot?: string;
}
export interface RoleMemoryRecord {
  id: string;
  roleId: string;
  scope: RoleMemoryScope;
  content: string;
  state: "proposed" | "active" | "dismissed" | "withdrawn" | "superseded";
  version: number;
  source: RoleMemorySource;
  createdAt: number;
  updatedAt: number;
  replacesId?: string;
  editedByUser?: boolean;
}
export interface RoleConversationLink {
  roleId: string;
  workspaceId: string;
  sessionId: string;
  createdAt: number;
}
export interface RoleRecordsState {
  version: 1;
  conversations: RoleConversationLink[];
  memories: RoleMemoryRecord[];
}
export const emptyRoleRecords = (): RoleRecordsState => ({
  version: 1,
  conversations: [],
  memories: [],
});

export const roleMemoryScopeKey = (scope: RoleMemoryScope) =>
  scope.kind === "global" ? "global" : `project:${scope.workspaceId}`;
const normalized = (text: string) =>
  text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const sameScope = (a: RoleMemoryScope, b: RoleMemoryScope) =>
  roleMemoryScopeKey(a) === roleMemoryScopeKey(b);

export function proposeRoleMemory(
  state: RoleRecordsState,
  input: Omit<RoleMemoryRecord, "id" | "state" | "version" | "createdAt" | "updatedAt">,
  now = Date.now(),
): RoleRecordsState {
  const content = input.content.trim();
  if (!content || content.length > 2400) throw Error("资料内容需为 1–2400 个字符");
  if (input.scope.kind === "project" && !input.scope.workspaceId)
    throw Error("请先选择资料所属项目");
  if (
    state.memories.some(
      (record) =>
        record.roleId === input.roleId &&
        sameScope(record.scope, input.scope) &&
        normalized(record.content) === normalized(content),
    )
  )
    return state;
  const previous = input.replacesId
    ? state.memories.find((record) => record.id === input.replacesId)
    : undefined;
  if (
    input.replacesId &&
    (!previous ||
      previous.roleId !== input.roleId ||
      !sameScope(previous.scope, input.scope) ||
      previous.state !== "active")
  )
    throw Error("原资料已发生变化，请刷新后重新编辑");
  return {
    ...state,
    memories: [
      ...state.memories,
      {
        ...input,
        content,
        id: crypto.randomUUID(),
        version: previous ? previous.version + 1 : 1,
        state: "proposed",
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

export function acceptRoleMemory(
  state: RoleRecordsState,
  id: string,
  now = Date.now(),
): RoleRecordsState {
  const candidate = state.memories.find((record) => record.id === id);
  if (!candidate || candidate.state !== "proposed") throw Error("该提议已处理，请刷新资料列表");
  const previous = candidate.replacesId
    ? state.memories.find((record) => record.id === candidate.replacesId)
    : undefined;
  if (
    candidate.replacesId &&
    (!previous ||
      previous.state !== "active" ||
      previous.roleId !== candidate.roleId ||
      !sameScope(previous.scope, candidate.scope))
  )
    throw Error("待替代资料已变化，请重新核对提议");
  return {
    ...state,
    memories: state.memories.map((record) =>
      record.id === id
        ? { ...record, state: "active", updatedAt: now }
        : record.id === candidate.replacesId
          ? { ...record, state: "superseded", updatedAt: now }
          : record,
    ),
  };
}

export function reviseRoleMemoryProposal(
  state: RoleRecordsState,
  id: string,
  content: string,
  now = Date.now(),
): RoleRecordsState {
  const value = content.trim();
  if (!value || value.length > 2400) throw Error("资料内容需为 1–2400 个字符");
  const proposal = state.memories.find((record) => record.id === id);
  if (!proposal || proposal.state !== "proposed") throw Error("该提议已处理，请重新打开资料");
  if (
    state.memories.some(
      (record) =>
        record.id !== id &&
        record.roleId === proposal.roleId &&
        sameScope(record.scope, proposal.scope) &&
        normalized(record.content) === normalized(value),
    )
  )
    throw Error("此范围已有相同资料，请直接查看已有记录");
  return {
    ...state,
    memories: state.memories.map((record) =>
      record.id === id ? { ...record, content: value, editedByUser: true, updatedAt: now } : record,
    ),
  };
}

export function withdrawRoleMemory(
  state: RoleRecordsState,
  id: string,
  now = Date.now(),
): RoleRecordsState {
  const record = state.memories.find((item) => item.id === id);
  if (!record || !["active", "proposed"].includes(record.state)) return state;
  return {
    ...state,
    memories: state.memories.map((item) =>
      item.id === id
        ? {
            ...item,
            state: item.state === "proposed" ? "dismissed" : "withdrawn",
            updatedAt: now,
          }
        : item,
    ),
  };
}

/** Only independently reviewed output becomes a candidate; completion alone grants no memory. */
export function proposeAcceptedRoleMemories(
  state: RoleRecordsState,
  sessions: Session[],
  roles: Pick<Role, "id">[],
  workspaceId?: string,
): RoleRecordsState {
  let next = state;
  const roleIds = new Set(roles.map((role) => role.id));
  for (const session of sessions) {
    const run = session.teamRun;
    if (
      !session.workspaceId ||
      (workspaceId && session.workspaceId !== workspaceId) ||
      run?.status !== "complete" ||
      run.review?.verdict !== "pass" ||
      !run.review.snapshot ||
      !run.review.evidence.length ||
      run.review.checks?.some((check) => !check.passed) ||
      run.requirements?.some(
        (requirement) =>
          !run.review?.checks?.some(
            (check) => check.requirementId === requirement.id && check.passed,
          ),
      )
    )
      continue;
    for (const artifact of run.governance?.artifacts || []) {
      const task = run.tasks.find((item) => item.id === artifact.taskId);
      if (
        !task ||
        task.status !== "completed" ||
        artifact.roleId !== task.roleId ||
        !roleIds.has(task.roleId) ||
        !artifact.summary.trim()
      )
        continue;
      const source: RoleMemorySource = {
        sessionId: session.id,
        taskId: task.id,
        teamRunId: run.id,
        messageId: task.messageId,
        title: artifact.title || task.title,
        createdAt:
          session.messages.find((message) => message.id === task.messageId)?.finishedAt ||
          session.created,
        reviewSnapshot: run.review.snapshot,
      };
      // A dismissed or withdrawn source stays handled after reloads and repeat host events.
      if (
        next.memories.some(
          (record) =>
            record.roleId === task.roleId &&
            record.source.sessionId === session.id &&
            record.source.teamRunId === run.id &&
            record.source.taskId === task.id &&
            record.source.title === source.title &&
            record.source.reviewSnapshot === source.reviewSnapshot,
        )
      )
        continue;
      const summary = Array.from(artifact.summary.trim()).slice(0, 1600).join("");
      next = proposeRoleMemory(next, {
        roleId: task.roleId,
        scope: { kind: "project", workspaceId: session.workspaceId },
        content: `已验收任务「${task.title.slice(0, 160)}」的成果记录：\n${summary}`,
        source,
      });
    }
  }
  return next;
}

export interface RoleWorkRecord {
  id: string;
  sessionId: string;
  messageId?: string;
  workspaceId: string;
  title: string;
  sessionName: string;
  status: TeamTask["status"] | "recorded";
  reviewed: boolean;
  createdAt: number;
  task?: TeamTask;
}
export function roleWorkRecords(
  sessions: Session[],
  roleId: string,
  workspaceId?: string,
): RoleWorkRecord[] {
  return sessions
    .flatMap((session) => {
      if (workspaceId && session.workspaceId !== workspaceId) return [];
      const run = session.teamRun;
      const records: RoleWorkRecord[] = run
        ? run.tasks
            .filter((task) => task.roleId === roleId)
            .map((task) => {
              const message = session.messages.find(
                (message) =>
                  message.id === task.messageId &&
                  (!message.teamRunId || message.teamRunId === run.id) &&
                  (!message.teamTaskId || message.teamTaskId === task.id) &&
                  (!message.roleId || message.roleId === task.roleId),
              );
              return {
                id: `${session.id}:${run.id}:${task.id}`,
                sessionId: session.id,
                messageId: session.archivedAt ? undefined : message?.id,
                workspaceId: session.workspaceId,
                title: task.title,
                sessionName: session.name,
                status: task.status,
                reviewed: run.status === "complete" && run.review?.verdict === "pass",
                createdAt: message?.time ?? session.created,
                task,
              };
            })
        : [];
      const known = new Set(records.map((record) => record.id));
      const historical = new Map<string, (typeof session.messages)[number]>();
      for (const message of session.messages) {
        if (message.roleId !== roleId || !message.teamRunId || !message.teamTaskId) continue;
        const id = `${session.id}:${message.teamRunId}:${message.teamTaskId}`;
        if (!known.has(id) && (!historical.has(id) || historical.get(id)!.time <= message.time))
          historical.set(id, message);
      }
      for (const [id, message] of historical)
        records.push({
          id,
          sessionId: session.id,
          messageId: session.archivedAt ? undefined : message.id,
          workspaceId: session.workspaceId,
          title: message.teamTaskTitle || "角色执行记录",
          sessionName: session.name,
          status:
            message.status === "thinking" || message.status === "approval"
              ? "running"
              : message.status === "completed" ||
                  message.status === "error" ||
                  message.status === "cancelled"
                ? message.status
                : "recorded",
          reviewed: false,
          createdAt: message.time,
        });
      return records;
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function roleForConversation(
  state: RoleRecordsState | undefined,
  sessionId: string,
  workspaceId: string,
) {
  return state?.conversations.find(
    (link) => link.sessionId === sessionId && link.workspaceId === workspaceId,
  )?.roleId;
}

function queryTerms(query: string): string[] {
  const words = normalized(query).match(/[a-z0-9_]{2,}|[\p{Script=Han}]+/gu) || [];
  return [
    ...new Set(
      words.flatMap((word) =>
        /[\p{Script=Han}]/u.test(word) && word.length > 2
          ? Array.from({ length: word.length - 1 }, (_, index) => word.slice(index, index + 2))
          : [word],
      ),
    ),
  ];
}
/** Character budget includes labels and provenance, and never mutates the stored history. */
export function selectRoleMemoryContext(
  state: RoleRecordsState | undefined,
  input: { roleId: string; workspaceId: string; query: string; budget?: number },
) {
  const terms = queryTerms(input.query);
  if (!terms.length) return { text: "", sources: [], usedChars: 0, truncated: false };
  const requestedBudget = input.budget ?? 2400;
  const budget = Number.isFinite(requestedBudget)
    ? Math.max(0, Math.min(6000, Math.floor(requestedBudget)))
    : 2400;
  const candidates = (state?.memories || [])
    .filter(
      (record) =>
        record.state === "active" &&
        record.roleId === input.roleId &&
        (record.scope.kind === "global" ||
          (input.workspaceId && record.scope.workspaceId === input.workspaceId)),
    )
    .map((record) => ({
      record,
      score: terms.reduce(
        (score, term) => score + (normalized(record.content).includes(term) ? 1 : 0),
        0,
      ),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt);
  let text = "";
  const sources: { memoryId: string; version: number; source: RoleMemorySource }[] = [];
  for (const { record } of candidates) {
    const line = `\n[资料 ${record.id} v${record.version} · ${record.scope.kind === "global" ? "通用" : "本项目"}]\n${record.content}\n`;
    if (text.length + line.length > budget) continue;
    text += line;
    sources.push({ memoryId: record.id, version: record.version, source: record.source });
  }
  return { text, sources, usedChars: text.length, truncated: sources.length < candidates.length };
}
