import type { Attachment, PermissionMode } from "./native-wire";

export type TaskInboxStage = "clarify" | "ready" | "running" | "review" | "done";
export type TaskSummaryPhase =
  | "queued"
  | "preparing"
  | "connecting"
  | "generating"
  | "validating"
  | "ready"
  | "error"
  | "cancelled";
export type TaskSummaryJob = {
  id: string;
  sessionId: string;
  messageId?: string;
  sourceName: string;
  agentName: string;
  phase: TaskSummaryPhase;
  revision: number;
  startedAt: number;
  updatedAt: number;
  result?: { title: string; instruction: string };
  error?: string;
};
export type TaskInboxReview = {
  id: string;
  runId?: string;
  verdict: "accept" | "rework" | "record";
  note: string;
  at: number;
};
export type TaskInboxAction = {
  id: string;
  revision: number;
  commandId: string;
  action: "clarify" | "ready" | "accept" | "rework" | "stop" | "delete" | "reorder";
  note?: string;
  beforeId?: string;
  runId?: string;
};
export type TaskInboxProposal = {
  idempotencyKey: string;
  draft: TaskInboxDraft;
  projectRequired?: boolean;
  requiredParameters?: string[];
  clarificationRequired?: boolean;
  clarificationNote?: string;
};

export type TaskInboxDraft = {
  title: string;
  instruction: string;
  note: string;
  /** References selected in the supplementary editor; resolved by the execution host. */
  mentionIds?: string[];
  attachments?: (Omit<Attachment, "preview"> & { preview?: string })[];
  workspaceId: string;
  agentId: string;
  profileId: string;
  nativeModel?: string;
  reasoningEffort?: string;
  permissionMode: PermissionMode;
  parameters: Record<string, string>;
};
/** The editable Markdown retains reference IDs; readers see their selected labels. */
export function taskInboxNoteText(note: string) {
  return note.replace(/\[@ [^\]]+\]/g, (token) => {
    const label = token.match(/\blabel="([^"]*)"/)?.[1];
    return label === undefined ? token : `@${label}`;
  });
}
export type TaskInboxSource = {
  kind: "manual" | "schedule" | "channel" | "mcp" | "agent" | "webhook" | "plugin";
  id: string;
  name: string;
  eventId: string;
  sessionId?: string;
  evidence?: string;
};
export type TaskInboxItem = TaskInboxDraft & {
  original?: TaskInboxDraft;
  id: string;
  revision: number;
  state: "pending" | "started" | "dismissed";
  source: TaskInboxSource;
  projectRequired: boolean;
  requiredParameters: string[];
  createdAt: number;
  updatedAt: number;
  sessionId?: string;
  runId?: string;
  executionStatus?: string;
  truncated?: boolean;
  stage?: TaskInboxStage;
  order?: number;
  clarificationRequired?: boolean;
  clarificationNote?: string;
  recordedStage?: "review" | "done";
  recordedEvidence?: string;
  reviews?: TaskInboxReview[];
  executionWaiting?: "question" | "permission";
  /** Host-verified ownership, including an explicit link to an existing conversation. */
  executionLinked?: boolean;
  controlPending?: string;
  resources?: TaskInboxResource[];
};
export type TaskInboxResource = {
  key: string;
  sessionId: string;
  pluginId: string;
  pluginName: string;
  kind: "requirement" | "design" | "deployment";
  id: string;
  title: string;
};
export type TaskInboxPage = {
  items: TaskInboxItem[];
  total: number;
  counts: Record<TaskInboxItem["state"], number>;
};
export const taskSourceLabel = (kind: TaskInboxSource["kind"]) =>
  ({
    manual: "手动添加",
    schedule: "定时检查",
    channel: "外部请求",
    mcp: "MCP 接口",
    agent: "会话提案",
    webhook: "Webhook",
    plugin: "插件提案",
  })[kind];
export function taskInboxMissing(
  item: TaskInboxDraft & { projectRequired: boolean; requiredParameters: string[] },
) {
  if (!item.title.trim()) return "请填写任务名称";
  if (!item.instruction.trim()) return "请填写任务说明";
  if (!item.agentId) return "请选择执行器";
  if (item.projectRequired && !item.workspaceId) return "请选择执行项目";
  const parameter = item.requiredParameters.find((key) => !item.parameters[key]?.trim());
  return parameter ? `请补充${parameter}` : "";
}
export function taskInboxStatus(item: TaskInboxItem) {
  if (item.state === "dismissed") return "已清理";
  const stage = taskInboxStage(item);
  if (stage === "done") return "已完成";
  if (stage === "review") return "待审核";
  if (stage === "clarify") return "待澄清";
  if (item.controlPending) return "正在停止";
  if (item.executionWaiting === "question") return "等待回答";
  if (item.executionWaiting === "permission") return "等待授权";
  if (item.state === "pending") return "待执行";
  return (
    (
      {
        queued: "等待执行",
        running: "执行中",
        completed: "待审核",
        error: "执行失败",
        interrupted: "已中断",
        cancelled: "已停止",
        removed: "已取消",
      } as Record<string, string>
    )[item.executionStatus || ""] || "已发起"
  );
}

/** Native stage is authoritative; fallback supports cached items from older hosts. */
export function taskInboxStage(item: TaskInboxItem): TaskInboxStage {
  if (item.stage) return item.stage;
  if (item.recordedStage) return item.recordedStage;
  if (item.clarificationRequired || (item.state === "pending" && taskInboxMissing(item)))
    return "clarify";
  if (item.state !== "started") return "ready";
  const accepted = item.reviews?.some(
    (review) => review.verdict === "accept" && review.runId === item.runId,
  );
  if (accepted) return "done";
  if (item.executionStatus === "completed") return "review";
  return ["queued", "running", "approval"].includes(item.executionStatus || "")
    ? "running"
    : "ready";
}

/** This controls affordances only. Native actions recheck revisions and actual execution. */
export function taskInboxCanMove(item: TaskInboxItem, target: TaskInboxStage): boolean {
  if (item.state === "dismissed" || item.controlPending) return false;
  const current = taskInboxStage(item);
  if (current === target) return true;
  if (current === "clarify")
    return item.state === "pending" && (target === "ready" || target === "running");
  if (current === "done") return false;
  if (current === "ready")
    return (
      (target === "clarify" && item.state === "pending") ||
      (target === "running" && !taskInboxMissing(item))
    );
  if (current === "running") return target === "ready";
  if (current === "review")
    return (
      target === "done" ||
      (target === "running" &&
        !!item.sessionId &&
        !!item.runId &&
        item.executionLinked !== false &&
        !taskInboxMissing(item))
    );
  return false;
}
