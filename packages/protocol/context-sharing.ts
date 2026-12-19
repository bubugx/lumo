/**
 * Cross-device task context and runtime projection.
 *
 * The execution host owns the task state. Controllers keep a projection made
 * from an immutable context snapshot and an ordered event stream. This module
 * deliberately contains no credentials, local paths, or provider secrets.
 */

export const CONTEXT_SCHEMA_VERSION = 1;
export const MAX_CONTEXT_INSTRUCTION = 80_000;
export const MAX_CONTEXT_ITEMS = 40;

export type ContextProjectRef = {
  logicalProjectId: string;
  role: "primary" | "additional";
  expectedRevision?: string;
};

export type ContextResourceRef = {
  kind: "skill" | "mcp" | "rule" | "knowledge" | "role";
  id: string;
  version?: string;
  digest?: string;
};

export type ContextAttachmentRef = {
  attachmentId: string;
  digest: string;
  size: number;
  mediaType: string;
};

export type ContextHistory = {
  mode: "remote_follow_up" | "new_run_with_pack" | "native_fork" | "checkpoint_handoff";
  sourceSessionId?: string;
  sourceMessageIds?: string[];
  summaryRef?: string;
  boundaryDigest?: string;
};

export type ContextExecutionPolicy = {
  permissionMode?: string;
  allowQueue: boolean;
  allowBackground: boolean;
  maxContinuationRounds?: number;
};

export type ContextSnapshot = {
  schemaVersion: number;
  snapshotId: string;
  taskId: string;
  attemptId: string;
  revision: number;
  digest: string;
  intent: {
    title: string;
    instruction: string;
    successCriteria: string[];
    constraints: string[];
  };
  projectRefs: ContextProjectRef[];
  resourceRefs: ContextResourceRef[];
  history: ContextHistory;
  attachments: ContextAttachmentRef[];
  executionPolicy: ContextExecutionPolicy;
};

export type ContextSnapshotInput = {
  snapshotId?: string;
  taskId: string;
  attemptId: string;
  revision?: number;
  title?: string;
  instruction: string;
  successCriteria?: string[];
  constraints?: string[];
  projectRefs?: ContextProjectRef[];
  resourceRefs?: ContextResourceRef[];
  history?: Partial<ContextHistory> & { mode?: ContextHistory["mode"] };
  attachments?: ContextAttachmentRef[];
  executionPolicy?: Partial<ContextExecutionPolicy>;
};

export type ContextState =
  | "dispatching"
  | "accepted"
  | "queued"
  | "running"
  | "waiting_input"
  | "waiting_approval"
  | "succeeded"
  | "failed"
  | "cancel_requested"
  | "cancelled"
  | "interrupted"
  | "unknown";

export type ContextRuntimeEvent = {
  eventId: string;
  streamId: string;
  taskId: string;
  attemptId: string;
  seq: number;
  revision: number;
  kind: string;
  state?: ContextState;
  commandId?: string;
  at: number;
  data?: Record<string, unknown>;
};

export type ContextProjection = {
  taskId: string;
  attemptId: string;
  snapshotId: string;
  snapshotDigest: string;
  revision: number;
  eventSeq: number;
  state: ContextState;
  sessionId?: string;
  result?: string;
  error?: string;
  lastEvent?: ContextRuntimeEvent;
};

export type ContextApplyResult =
  | { kind: "applied"; projection: ContextProjection }
  | { kind: "duplicate"; projection: ContextProjection }
  | { kind: "stale"; projection: ContextProjection }
  | { kind: "gap"; projection: ContextProjection; expectedSeq: number; receivedSeq: number };

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function boundedText(value: unknown, name: string, max: number, required = false) {
  if (typeof value !== "string") throw new Error(name + " 无效");
  if (required && !value.trim()) throw new Error(name + " 不能为空");
  if (value.length > max || value.includes("\0")) throw new Error(name + " 超出长度限制");
  return value;
}

function id(value: unknown, name: string) {
  if (typeof value !== "string" || !idPattern.test(value)) throw new Error(name + " 无效");
  return value;
}

function list(value: unknown, name: string, max: number) {
  if (value === undefined) return [] as unknown[];
  if (!Array.isArray(value) || value.length > max) throw new Error(name + " 无效");
  return value;
}

function textList(value: unknown, name: string, max = 2000, count = MAX_CONTEXT_ITEMS) {
  return list(value, name, count).map((item) => boundedText(item, name, max, true));
}

function sortedObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedObject);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, sortedObject(item)]),
  );
}

/** Stable, dependency-free digest suitable for identity and conflict checks. */
export function contextDigest(value: unknown) {
  const input = JSON.stringify(sortedObject(value));
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return "fnv1a-" + (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeProjectRefs(value: unknown): ContextProjectRef[] {
  return list(value, "项目引用", MAX_CONTEXT_ITEMS).map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("项目引用无效");
    const ref = item as Record<string, unknown>;
    if (ref.role !== "primary" && ref.role !== "additional") throw new Error("项目角色无效");
    return {
      logicalProjectId: id(ref.logicalProjectId, "项目标识"),
      role: ref.role,
      ...(ref.expectedRevision === undefined
        ? {}
        : { expectedRevision: boundedText(ref.expectedRevision, "项目版本", 240) }),
    };
  });
}

function normalizeResourceRefs(value: unknown): ContextResourceRef[] {
  return list(value, "资源引用", MAX_CONTEXT_ITEMS).map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("资源引用无效");
    const ref = item as Record<string, unknown>;
    if (!["skill", "mcp", "rule", "knowledge", "role"].includes(String(ref.kind)))
      throw new Error("资源类型无效");
    return {
      kind: ref.kind as ContextResourceRef["kind"],
      id: id(ref.id, "资源标识"),
      ...(ref.version === undefined ? {} : { version: boundedText(ref.version, "资源版本", 240) }),
      ...(ref.digest === undefined ? {} : { digest: boundedText(ref.digest, "资源摘要", 240) }),
    };
  });
}

function normalizeAttachments(value: unknown): ContextAttachmentRef[] {
  return list(value, "附件引用", MAX_CONTEXT_ITEMS).map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("附件引用无效");
    const ref = item as Record<string, unknown>;
    const size = ref.size;
    if (!Number.isSafeInteger(size) || Number(size) < 0 || Number(size) > 20 * 1024 * 1024)
      throw new Error("附件大小无效");
    return {
      attachmentId: id(ref.attachmentId, "附件标识"),
      digest: boundedText(ref.digest, "附件摘要", 240, true),
      size: Number(size),
      mediaType: boundedText(ref.mediaType, "附件类型", 160, true),
    };
  });
}

function normalizeHistory(value: ContextSnapshotInput["history"]): ContextHistory {
  const history = value || {};
  const mode = history.mode || "new_run_with_pack";
  if (
    !["remote_follow_up", "new_run_with_pack", "native_fork", "checkpoint_handoff"].includes(mode)
  )
    throw new Error("上下文继承模式无效");
  const optional = (key: keyof ContextHistory, max: number) =>
    history[key] === undefined
      ? undefined
      : boundedText(history[key], "历史" + String(key), max, true);
  const sourceMessageIds =
    history.sourceMessageIds === undefined
      ? undefined
      : textList(history.sourceMessageIds, "历史消息", 240, 100);
  const sourceSessionId = optional("sourceSessionId", 160);
  const summaryRef = optional("summaryRef", 240);
  const boundaryDigest = optional("boundaryDigest", 240);
  return {
    mode,
    ...(sourceSessionId ? { sourceSessionId } : {}),
    ...(sourceMessageIds ? { sourceMessageIds } : {}),
    ...(summaryRef ? { summaryRef } : {}),
    ...(boundaryDigest ? { boundaryDigest } : {}),
  };
}

function withoutDigest(snapshot: ContextSnapshot) {
  const { digest: _digest, ...content } = snapshot;
  return content;
}

export function createContextSnapshot(input: ContextSnapshotInput): ContextSnapshot {
  const taskId = id(input.taskId, "任务标识");
  const attemptId = id(input.attemptId, "执行标识");
  const revision = input.revision === undefined ? 1 : input.revision;
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 1_000_000)
    throw new Error("上下文版本无效");
  const snapshot: ContextSnapshot = {
    schemaVersion: CONTEXT_SCHEMA_VERSION,
    snapshotId: id(input.snapshotId || taskId + "." + attemptId + "." + revision, "快照标识"),
    taskId,
    attemptId,
    revision,
    digest: "",
    intent: {
      title: boundedText(input.title || "远程任务", "任务标题", 200, true),
      instruction: boundedText(input.instruction, "任务说明", MAX_CONTEXT_INSTRUCTION, true),
      successCriteria: textList(input.successCriteria, "成功标准"),
      constraints: textList(input.constraints, "约束"),
    },
    projectRefs: normalizeProjectRefs(input.projectRefs),
    resourceRefs: normalizeResourceRefs(input.resourceRefs),
    history: normalizeHistory(input.history),
    attachments: normalizeAttachments(input.attachments),
    executionPolicy: {
      ...(input.executionPolicy?.permissionMode === undefined
        ? {}
        : {
            permissionMode: boundedText(input.executionPolicy.permissionMode, "权限模式", 80, true),
          }),
      allowQueue: input.executionPolicy?.allowQueue ?? true,
      allowBackground: input.executionPolicy?.allowBackground ?? false,
      ...(input.executionPolicy?.maxContinuationRounds === undefined
        ? {}
        : { maxContinuationRounds: input.executionPolicy.maxContinuationRounds }),
    },
  };
  if (typeof snapshot.executionPolicy.allowQueue !== "boolean") throw new Error("队列能力无效");
  if (typeof snapshot.executionPolicy.allowBackground !== "boolean")
    throw new Error("后台能力无效");
  if (
    snapshot.executionPolicy.maxContinuationRounds !== undefined &&
    (!Number.isSafeInteger(snapshot.executionPolicy.maxContinuationRounds) ||
      snapshot.executionPolicy.maxContinuationRounds < 0 ||
      snapshot.executionPolicy.maxContinuationRounds > 20)
  )
    throw new Error("接续轮数无效");
  snapshot.digest = contextDigest(withoutDigest(snapshot));
  return snapshot;
}

export function assertContextSnapshot(value: unknown): ContextSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("上下文快照无效");
  const raw = value as Partial<ContextSnapshot> & { intent?: Record<string, unknown> };
  const intent = raw.intent;
  if (!intent || typeof intent !== "object" || Array.isArray(intent))
    throw new Error("上下文意图无效");
  const snapshot = createContextSnapshot({
    snapshotId: raw.snapshotId,
    taskId: raw.taskId as string,
    attemptId: raw.attemptId as string,
    revision: raw.revision,
    title: intent.title as string,
    instruction: intent.instruction as string,
    successCriteria: intent.successCriteria as string[],
    constraints: intent.constraints as string[],
    projectRefs: raw.projectRefs,
    resourceRefs: raw.resourceRefs,
    history: raw.history,
    attachments: raw.attachments,
    executionPolicy: raw.executionPolicy,
  });
  if (raw.schemaVersion !== CONTEXT_SCHEMA_VERSION || raw.digest !== snapshot.digest)
    throw new Error("上下文快照摘要不匹配");
  return snapshot;
}

export function initialContextProjection(
  snapshot: ContextSnapshot,
  sessionId?: string,
): ContextProjection {
  return {
    taskId: snapshot.taskId,
    attemptId: snapshot.attemptId,
    snapshotId: snapshot.snapshotId,
    snapshotDigest: snapshot.digest,
    revision: snapshot.revision,
    eventSeq: 0,
    state: "dispatching",
    ...(sessionId ? { sessionId } : {}),
  };
}

const terminalStates = new Set<ContextState>(["succeeded", "failed", "cancelled", "interrupted"]);

function canTransition(from: ContextState, to: ContextState) {
  if (from === to) return true;
  if (terminalStates.has(from)) return false;
  if (to === "dispatching") return false;
  if (to === "cancel_requested") return true;
  if (from === "dispatching") return ["accepted", "queued", "running", "failed"].includes(to);
  if (from === "accepted")
    return [
      "queued",
      "running",
      "waiting_input",
      "waiting_approval",
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
    ].includes(to);
  if (from === "queued")
    return [
      "running",
      "waiting_input",
      "waiting_approval",
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
    ].includes(to);
  if (from === "running")
    return [
      "queued",
      "waiting_input",
      "waiting_approval",
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
    ].includes(to);
  if (from === "waiting_input" || from === "waiting_approval")
    return ["queued", "running", "succeeded", "failed", "cancelled", "interrupted"].includes(to);
  if (from === "cancel_requested") return ["cancelled", "failed", "interrupted"].includes(to);
  return to === "unknown";
}

export function applyContextEvent(
  projection: ContextProjection,
  event: ContextRuntimeEvent,
): ContextApplyResult {
  if (
    event.streamId !== projection.attemptId ||
    event.taskId !== projection.taskId ||
    event.attemptId !== projection.attemptId
  )
    throw new Error("上下文事件不属于当前执行");
  if (!Number.isSafeInteger(event.seq) || event.seq < 1) throw new Error("上下文事件序号无效");
  if (event.seq <= projection.eventSeq) return { kind: "duplicate", projection };
  if (event.seq > projection.eventSeq + 1)
    return {
      kind: "gap",
      projection,
      expectedSeq: projection.eventSeq + 1,
      receivedSeq: event.seq,
    };
  if (!Number.isSafeInteger(event.revision) || event.revision < projection.revision)
    return { kind: "stale", projection };
  if (event.state && !canTransition(projection.state, event.state))
    throw new Error("上下文状态不能从 " + projection.state + " 切换到 " + event.state);
  const next: ContextProjection = {
    ...projection,
    eventSeq: event.seq,
    revision: Math.max(projection.revision, event.revision),
    ...(event.state ? { state: event.state } : {}),
    ...(event.data?.sessionId && typeof event.data.sessionId === "string"
      ? { sessionId: event.data.sessionId }
      : {}),
    ...(event.data?.result && typeof event.data.result === "string"
      ? { result: event.data.result }
      : {}),
    ...(event.data?.error && typeof event.data.error === "string"
      ? { error: event.data.error }
      : {}),
    lastEvent: event,
  };
  return { kind: "applied", projection: next };
}

export function applyContextEvents(
  projection: ContextProjection,
  events: ContextRuntimeEvent[],
): ContextApplyResult {
  let current: ContextApplyResult = { kind: "applied", projection };
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    current = applyContextEvent(current.projection, event);
    if (current.kind === "gap") return current;
  }
  return current;
}
