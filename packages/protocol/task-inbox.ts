import { chineseCopy, type Translate } from "./localization.ts";
import type { Attachment, PermissionMode } from "./native-wire";
import { readMentionShortcode } from "./message-text.ts";
import type { ExecutionSite } from "./execution-site.ts";

export type TaskInboxStage = "clarify" | "ready" | "running" | "review" | "done";
export type TaskAutomation = {
  /** @deprecated Legacy wire field. Dispatch follows the global scheduler. */
  enabled?: boolean;
  roleMode: "auto" | "specified" | "direct";
  roleId?: string;
  dependencies: string[];
  columnId?: string;
  rules: string;
  /** @deprecated Legacy wire field. Automatic continuation has no round limit. */
  maxAttempts?: number;
};
export type TaskWorkflowColumn = {
  id: string;
  name: string;
  /** @deprecated Queues group tasks across stages; accepted from older clients. */
  stage?: TaskInboxStage;
  /** @deprecated Legacy wire field. Queues group tasks. */
  automatic?: boolean;
};
export type TaskAutomationSettings = {
  revision: number;
  enabled: boolean;
  defaultPermissionMode?: PermissionMode;
  concurrency: number;
  /** @deprecated Accepted from older clients; waiting tasks are unlimited. */
  maxWaiting?: number;
  rules: string;
  mentionIds?: string[];
  notificationChannelIds: string[];
  columns: TaskWorkflowColumn[];
  retentionDays?: number;
};
/** Defaults used by every newly created or inherited task on an execution computer. */
export type TaskDefaultsSettings = {
  revision: number;
  permissionMode: PermissionMode;
  /** Empty means that a task keeps its selected executor. */
  agentId?: string;
  profileId?: string;
  nativeModel?: string;
  reasoningEffort?: string;
  roleMode?: TaskAutomation["roleMode"];
  roleId?: string;
};
export type TaskWorkspace = {
  path: string;
  /** User-selected directories are retained and never removed by task cleanup. */
  custom?: boolean;
  source: string;
  kind: "directory" | "worktree" | "project";
  status: "ready" | "released" | "cleanup-error" | "releasing" | "restoring";
  baseCommit?: string;
  retainedCommit?: string;
  outputRoot: string;
  error?: string;
  additional?: TaskWorkspace[];
};
type TaskRoleChoice = { id?: string; name: string; version: number; reason: string };
export type TaskManagement = {
  archivedAt?: number;
  attempt: number;
  error?: string;
  rulesSnapshot: string;
  /** Policy used for the recorded role assignment, independent of the next turn's draft. */
  rolePolicy?: string;
  role?: TaskRoleChoice;
  nextRole?: TaskRoleChoice;
  workspace?: TaskWorkspace;
  /** Explicit cleanup request, processed by the host once execution is idle. */
  workspaceCleanupRequested?: string;
  checkpointRun?: string;
  notificationError?: string;
  checkpointError?: string;
  waitingSuspended?: boolean;
  waitingReason?: string;
  queueConfirmationRequired?: boolean;
  resumedApproval?: string;
};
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
  action:
    | "clarify"
    | "ready"
    | "record-review"
    | "mark-review"
    | "mark-done"
    | "accept"
    | "rework"
    | "stop"
    | "delete"
    | "reorder"
    | "archive"
    | "unarchive"
    | "release"
    | "restore-workspace"
    | "request-cleanup"
    | "cancel-cleanup"
    | "enable-auto"
    | "pause-auto"
    | "queue"
    | "continue-session"
    | "reassign-role"
    | "link-session";
  /** Feedback or instructions, or the selected ID for link-session and reassign-role. */
  note?: string;
  beforeId?: string;
  /** Apply the drop position with the state change, including a drop at the end. */
  place?: boolean;
  runId?: string;
  /** Save edits in the same operation when linking a task to an existing conversation. */
  draft?: TaskInboxDraft;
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
  automation?: TaskAutomation;
  /** Wait for an explicit first dispatch even when automatic execution is enabled. */
  manualDispatch?: boolean;
  title: string;
  instruction: string;
  note: string;
  /** References selected in the supplementary editor; resolved by the execution host. */
  mentionIds?: string[];
  attachments?: (Omit<Attachment, "preview"> & { preview?: string })[];
  workspaceId: string;
  /** Selected projects, ordered with the primary execution project first. */
  workspaceIds?: string[];
  /** Projects run in place by default; worktree and custom locations are explicit. */
  workspaceMode?: "project" | "worktree" | "custom";
  /** Required for custom locations, interpreted on the execution computer. */
  workspacePath?: string;
  agentId: string;
  profileId: string;
  nativeModel?: string;
  reasoningEffort?: string;
  /** Resolve the execution computer's task default when starting each turn. */
  permissionMode: PermissionMode | "default";
  parameters: Record<string, string>;
};
export function taskInboxWorkspaceIds(draft: Pick<TaskInboxDraft, "workspaceId" | "workspaceIds">) {
  return [...new Set([draft.workspaceId, ...(draft.workspaceIds || [])].filter(Boolean))];
}
/** Older drafts specified custom locations through the path alone. */
export function taskInboxWorkspaceMode(
  draft: Pick<TaskInboxDraft, "workspaceMode" | "workspacePath">,
): NonNullable<TaskInboxDraft["workspaceMode"]> {
  return draft.workspacePath?.trim() ? "custom" : draft.workspaceMode || "project";
}
/** The editable Markdown retains reference IDs; readers see their selected labels. */
export function taskInboxNoteText(note: string) {
  return note.replace(/\[@ [^\]]+\]/g, (token) => {
    const { label } = readMentionShortcode(token);
    return label === undefined ? token : `@${label}`;
  });
}
export type TaskInboxSource = {
  kind: "manual" | "schedule" | "channel" | "mcp" | "agent" | "webhook" | "plugin" | "team";
  id: string;
  name: string;
  eventId: string;
  sessionId?: string;
  evidence?: string;
};
export type TaskInboxItem = TaskInboxDraft & {
  management?: TaskManagement;
  original?: TaskInboxDraft;
  id: string;
  revision: number;
  state: "pending" | "started" | "dismissed";
  source: TaskInboxSource;
  /** Shared task backing a Host item, including personal items assigned later. */
  collaborationTaskId?: string;
  projectRequired: boolean;
  requiredParameters: string[];
  createdAt: number;
  updatedAt: number;
  sessionId?: string;
  runId?: string;
  executionStatus?: string;
  executionSite?: ExecutionSite;
  truncated?: boolean;
  stage?: TaskInboxStage;
  order?: number;
  orderRebased?: boolean;
  clarificationRequired?: boolean;
  clarificationNote?: string;
  recordedStage?: "running" | "review" | "done";
  recordedEvidence?: string;
  reviews?: TaskInboxReview[];
  executionWaiting?: "question" | "permission";
  /** Host-verified ownership, including an explicit link to an existing conversation. */
  executionLinked?: boolean;
  /** The execution host confirmed that the linked conversation was removed. */
  executionSessionMissing?: boolean;
  controlPending?: string;
  resources?: TaskInboxResource[];
  notesUpdatedAt?: number;
};
export function inboxCollaborationTaskId(item: TaskInboxItem) {
  return (
    item.collaborationTaskId ?? (item.source?.kind === "team" ? item.source.eventId : undefined)
  );
}

export type TaskTimelineCursor = { at: number; id: string };
export type TaskTimelineNote = {
  kind: "note";
  text: string;
  revision: number;
  editedAt?: number | null;
  parentId?: string;
  mentionIds?: string[];
  attachments?: TaskInboxDraft["attachments"];
};
export type TaskTimelineEntry = TaskTimelineCursor &
  (
    | TaskTimelineNote
    | { kind: "change"; fields: { field: string; before?: string; after?: string }[] }
    | { kind: "stage"; from: TaskInboxStage; to: TaskInboxStage; note?: string | null }
    | { kind: "archive"; archived: boolean }
    | {
        kind: "session";
        sessionId?: string;
        previousSessionId?: string;
        previousRole?: string;
        role?: string;
      }
    | { kind: "run"; status: string; finishedAt?: number | null; error?: string | null }
    | { kind: "recordedProgress"; text: string }
  );
export type TaskTimelinePage = {
  entries: TaskTimelineEntry[];
  before: TaskTimelineCursor | null;
  replies?: (TaskTimelineCursor & TaskTimelineNote)[];
};
export type TaskTimelineNoteInput = {
  id: string;
  revision?: number;
  parentId?: string;
  text: string;
  mentionIds?: string[];
  attachments?: TaskInboxDraft["attachments"];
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
export const taskSourceLabel = (
  kind: TaskInboxSource["kind"],
  translate: Translate = chineseCopy,
) =>
  ({
    manual: translate("手动添加", "Added manually"),
    schedule: translate("定时检查", "Scheduled check"),
    channel: translate("外部请求", "External request"),
    mcp: translate("MCP 接口", "MCP interface"),
    agent: translate("会话提案", "Conversation proposal"),
    webhook: "Webhook",
    plugin: translate("插件提案", "Plugin proposal"),
    team: translate("团队任务", "Team task"),
  })[kind];
export function taskInboxMissing(
  item: TaskInboxDraft & { projectRequired: boolean; requiredParameters: string[] },
  translate: Translate = chineseCopy,
) {
  if (!item.title.trim()) return translate("请填写任务名称", "Enter a task name");
  if (!item.instruction.trim()) return translate("请填写任务说明", "Enter instructions");
  if (!item.agentId) return translate("请选择执行器", "Choose an Executor");
  if (item.projectRequired && !item.workspaceId)
    return translate("请选择执行项目", "Choose an execution project");
  const parameter = item.requiredParameters.find((key) => !item.parameters[key]?.trim());
  return parameter ? translate(`请补充${parameter}`, `Provide ${parameter}`) : "";
}
export function taskInboxStatus(item: TaskInboxItem, translate: Translate = chineseCopy) {
  if (item.management?.workspace?.status === "releasing")
    return translate("正在保存并释放现场", "Saving and releasing the workspace");
  if (item.management?.workspace?.status === "restoring")
    return translate("正在恢复现场", "Restoring the workspace");
  if (item.management?.archivedAt) return translate("已归档", "Archived");
  if (item.state === "dismissed") return translate("已清理", "Cleared");
  if (item.management?.resumedApproval)
    return translate("已处理 · 等待继续", "Responded · Waiting to resume");
  if (item.management?.error) return translate("自动执行待处理", "Automatic execution pending");
  if (item.management?.waitingReason) return item.management.waitingReason;
  const stage = taskInboxStage(item);
  if (stage === "done") return translate("已完成", "Completed");
  if (stage === "review") return translate("待审核", "Awaiting review");
  if (stage === "clarify") return translate("待澄清", "Needs clarification");
  if (item.state === "pending" && item.manualDispatch)
    return translate("待手动派发", "Waiting for manual dispatch");
  if (item.recordedStage === "running") return translate("外部执行中", "Running externally");
  if (item.controlPending) return translate("正在停止", "Stopping");
  if (item.executionWaiting === "question") return translate("等待回答", "Awaiting response");
  if (item.executionWaiting === "permission")
    return translate("等待授权", "Awaiting authorization");
  if (item.state === "pending" || (stage === "ready" && item.executionStatus === "completed"))
    return translate("待执行", "Ready to run");
  return (
    (
      {
        queued: translate("等待执行", "Waiting to run"),
        running: translate("执行中", "Running"),
        completed: translate("待审核", "Awaiting review"),
        error: translate("执行失败", "Execution failed"),
        interrupted: translate("已中断", "Interrupted"),
        cancelled: translate("已停止", "Stopped"),
        removed: translate("已取消", "Canceled"),
      } as Record<string, string>
    )[item.executionStatus || ""] || translate("已发起", "Started")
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
  if (item.reviews?.some((review) => review.verdict === "rework" && review.runId === item.runId))
    return "ready";
  if (item.executionStatus === "completed") return "review";
  return ["queued", "running", "approval"].includes(item.executionStatus || "")
    ? "running"
    : "ready";
}

/** This controls affordances only. Native actions recheck revisions and actual execution. */
export function taskInboxCanMove(item: TaskInboxItem, target: TaskInboxStage): boolean {
  if (item.state === "dismissed" || item.controlPending || item.management?.archivedAt)
    return false;
  const current = taskInboxStage(item);
  if (current === target) return true;
  if (current === "clarify")
    return item.state === "pending" && (target === "ready" || target === "running");
  if (current === "done") return false;
  if (current === "ready")
    return (
      (target === "clarify" && item.state === "pending") ||
      (target === "running" && !taskInboxMissing(item)) ||
      target === "review" ||
      target === "done"
    );
  if (current === "running") return !item.recordedStage && target === "ready";
  if (current === "review")
    return (
      target === "done" ||
      (target === "running" &&
        !item.recordedStage &&
        !!item.sessionId &&
        !!item.runId &&
        item.executionLinked !== false &&
        !taskInboxMissing(item))
    );
  return false;
}
