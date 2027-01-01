import { chineseCopy, type Translate } from "./localization.ts";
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
  roleName?: string;
  roleVersion?: number;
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

export function lumoActivity(
  parent: LumoParent,
  work: LumoWorkState[],
  translate: Translate = chineseCopy,
) {
  if (!parent) return;
  const statuses = [parent.status, ...work.map(lumoWorkState)];
  if (statuses.some(lumoWorkNeedsAttention))
    return {
      state: "approval",
      label: translate("待你处理", "Needs your attention"),
      description: translate(
        "Lumo 管家有工作等待你处理",
        "Lumo Assistant has work that needs your attention",
      ),
    };
  if (statuses.some((status) => ["thinking", "running", "accepted"].includes(status)))
    return {
      state: "running",
      label: translate("执行中", "Running"),
      description: translate("Lumo 管家正在执行", "Lumo Assistant is working"),
    };
  if (statuses.includes("stopping"))
    return {
      state: "stopping",
      label: translate("停止中", "Stopping"),
      description: translate("Lumo 管家正在停止工作", "Lumo Assistant is stopping work"),
    };
  if (
    statuses.some((status) => ["queued", "pending"].includes(status)) ||
    (parent.queueCount && !parent.queuePaused)
  )
    return {
      state: "queued",
      label: translate("排队中", "Queued"),
      description: translate("Lumo 管家的工作正在排队", "Lumo Assistant's work is queued"),
    };
  if (statuses.includes("paused") || (parent.queueCount && parent.queuePaused))
    return {
      state: "paused",
      label: translate("已暂停", "Paused"),
      description: translate("Lumo 管家的工作已暂停", "Lumo Assistant's work is paused"),
    };
}

export function lumoWorkStatus(status: string, translate: Translate = chineseCopy) {
  if (["thinking", "running", "accepted"].includes(status)) return translate("执行中", "Running");
  if (["completed", "succeeded"].includes(status)) return translate("已完成", "Completed");
  if (status === "review") return translate("待审核", "Awaiting review");
  if (status === "clarify") return translate("待澄清", "Needs clarification");
  if (status === "question") return translate("等待回答", "Awaiting response");
  if (status === "permission") return translate("等待授权", "Awaiting authorization");
  if (status === "archived") return translate("已归档", "Archived");
  if (status === "deleted") return translate("已删除", "Deleted");
  if (["error", "failed", "interrupted"].includes(status))
    return translate("执行失败", "Execution failed");
  if (status === "cancelled") return translate("已停止", "Stopped");
  if (status === "approval" || status === "waiting")
    return translate("待你处理", "Needs your attention");
  if (status === "stopping") return translate("停止中", "Stopping");
  if (status === "paused") return translate("已暂停", "Paused");
  if (status === "idle") return translate("未开始", "Not started");
  return translate("排队中", "Queued");
}
