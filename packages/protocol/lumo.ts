import type { PermissionMode } from "./native-wire";
import type { TaskInboxStage } from "./task-inbox";

export interface LumoSettings {
  agentId?: string;
  providerInstanceId?: string;
  profileId?: string;
  nativeModel?: string;
  reasoningEffort?: string;
  permissionMode?: PermissionMode;
  confirmDispatch?: boolean;
  /** Allow enabled plugins with concierge.push permission to wake Lumo concierge. */
  allowPluginWake?: boolean;
  instructions?: string;
  /** Omitted means all available roles; an empty array disables role selection. */
  roleIds?: string[];
}

export type LumoWork = {
  id: string;
  kind: "task" | "session";
  title: string;
  sessionId?: string;
  sourceRunId?: string;
  status: string;
  stage?: TaskInboxStage;
  waiting?: string;
  notice?: string;
  teamId?: string;
  revision?: number;
  archived?: boolean;
  agentId: string;
  roleId?: string;
  reason?: string;
  taskId?: string;
  workspaceId?: string;
  workspaceIds?: string[];
  /** A delegated conversation has produced an assistant reply that can be reopened. */
  hasReply?: boolean;
  /** Last activity time used to keep recent replies ahead of old history. */
  updatedAt?: number;
};

export type LumoSettingsView = {
  settings: LumoSettings;
  revision: string;
  agentIds: string[];
};

export type LumoAppearanceView = { version: string; image: string };

export type LumoPluginSource = {
  pluginId: string;
  pluginName: string;
  mode: "notify" | "wake";
  title?: string;
  sourceRef?: { label: string; url?: string };
};

export function isLumoAppearanceImage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 100_000 &&
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value)
  );
}

export type LumoMotionState =
  | "idle"
  | "thinking"
  | "running"
  | "approval"
  | "queued"
  | "paused"
  | "stopping"
  | "completed"
  | "error"
  | "cancelled";
type LumoParent = { status: string; queueCount?: number; queuePaused?: boolean } | undefined;
type LumoWorkState = Pick<LumoWork, "status"> &
  Partial<Pick<LumoWork, "kind" | "stage" | "waiting" | "archived">>;

export function lumoWorkState({ status, kind, stage, waiting, archived }: LumoWorkState) {
  if (status === "deleted") return status;
  if (archived) return "archived";
  if (kind === "task") {
    if (stage === "done") return "completed";
    if (stage === "review" || stage === "clarify") return stage;
    if (["completed", "succeeded"].includes(status))
      return stage === "running" ? "running" : "review";
  }
  if (status === "approval" && (waiting === "question" || waiting === "permission")) return waiting;
  if (status === "removed") return "cancelled";
  return status;
}

export function lumoWorkNeedsAttention(state: string) {
  return ["approval", "question", "permission", "clarify", "review", "waiting"].includes(state);
}

export function lumoMotionState(parent: LumoParent, work: LumoWorkState[]): LumoMotionState {
  const active = lumoActivity(parent, work);
  if (active?.state === "running")
    return work.some((item) => ["thinking", "running", "accepted"].includes(lumoWorkState(item)))
      ? "running"
      : "thinking";
  if (active) return active.state as LumoMotionState;
  return parent?.status === "error"
    ? "error"
    : parent?.status === "cancelled"
      ? "cancelled"
      : "idle";
}
const working = (state: string) =>
  [
    "thinking",
    "running",
    "accepted",
    "approval",
    "queued",
    "pending",
    "paused",
    "stopping",
  ].includes(state);
const outcome = (state: string) =>
  ["error", "failed", "interrupted"].includes(state)
    ? "error"
    : state === "cancelled" || state === "deleted"
      ? "cancelled"
      : undefined;
export type LumoMotionFrame = {
  scope: string;
  base: LumoMotionState;
  state: LumoMotionState;
  until: number;
  work: Record<string, string>;
  failures: Record<string, "error" | "cancelled">;
};

/** Celebrate a settled work cycle once; historical failures and old completions do not replay. */
export function advanceLumoMotion(
  previous: LumoMotionFrame | undefined,
  scope: string,
  parent: LumoParent,
  work: (LumoWorkState & Pick<LumoWork, "id">)[],
  now: number,
): LumoMotionFrame {
  const base = lumoMotionState(parent, work);
  const next: LumoMotionFrame = {
    scope,
    base,
    state: base,
    until: 0,
    work: Object.fromEntries(work.map((item) => [item.id, item.status])),
    failures: {},
  };
  if (!previous || previous.scope !== scope) return next;
  const failures = working(base) && !working(previous.base) ? {} : { ...previous.failures };
  for (const item of work) {
    const failed = outcome(item.status);
    if (working(previous.work[item.id]) && failed) failures[item.id] = failed;
    else if (!failed) delete failures[item.id];
  }
  next.failures = failures;
  if (base === "idle" && working(previous.base)) {
    next.state = Object.values(failures).includes("error")
      ? "error"
      : Object.values(failures).includes("cancelled")
        ? "cancelled"
        : "completed";
    next.until = now + 2600;
  } else if (base === "idle" && previous.until > now) {
    next.state = previous.state;
    next.until = previous.until;
  }
  return next;
}

export function lumoActivity(parent: LumoParent, work: LumoWorkState[]) {
  if (!parent) return;
  const statuses = [parent.status, ...work.map(lumoWorkState)];
  if (statuses.some(lumoWorkNeedsAttention))
    return { state: "approval", label: "待你处理", description: "Lumo 管家有工作等待你处理" };
  if (statuses.some((status) => ["thinking", "running", "accepted"].includes(status)))
    return { state: "running", label: "执行中", description: "Lumo 管家正在执行" };
  if (statuses.includes("stopping"))
    return { state: "stopping", label: "停止中", description: "Lumo 管家正在停止工作" };
  if (
    statuses.some((status) => ["queued", "pending"].includes(status)) ||
    (parent.queueCount && !parent.queuePaused)
  )
    return { state: "queued", label: "排队中", description: "Lumo 管家的工作正在排队" };
  if (statuses.includes("paused") || (parent.queueCount && parent.queuePaused))
    return { state: "paused", label: "已暂停", description: "Lumo 管家的工作已暂停" };
}

export function lumoWorkStatus(status: string) {
  if (["thinking", "running", "accepted"].includes(status)) return "执行中";
  if (["completed", "succeeded"].includes(status)) return "已完成";
  if (status === "review") return "待审核";
  if (status === "clarify") return "待澄清";
  if (status === "question") return "等待回答";
  if (status === "permission") return "等待授权";
  if (status === "archived") return "已归档";
  if (status === "deleted") return "已删除";
  if (["error", "failed", "interrupted"].includes(status)) return "执行失败";
  if (status === "cancelled") return "已停止";
  if (status === "approval" || status === "waiting") return "待你处理";
  if (status === "stopping") return "停止中";
  if (status === "paused") return "已暂停";
  if (status === "idle") return "未开始";
  return "排队中";
}
