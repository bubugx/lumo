import type { PermissionMode } from "./native-wire";

export interface LumoSettings {
  agentId?: string;
  providerInstanceId?: string;
  profileId?: string;
  nativeModel?: string;
  reasoningEffort?: string;
  permissionMode?: PermissionMode;
  confirmDispatch?: boolean;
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
  agentId: string;
  roleId?: string;
  reason?: string;
  taskId?: string;
  workspaceId?: string;
  workspaceIds?: string[];
};

export type LumoSettingsView = {
  settings: LumoSettings;
  revision: string;
  agentIds: string[];
};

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
export function lumoMotionState(
  parent: LumoParent,
  work: Pick<LumoWork, "status">[],
): LumoMotionState {
  const active = lumoActivity(parent, work);
  if (active?.state === "running")
    return work.some((item) => ["thinking", "running", "accepted"].includes(item.status))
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
    : state === "cancelled"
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
  work: Pick<LumoWork, "id" | "status">[],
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
  parent: { status: string; queueCount?: number; queuePaused?: boolean } | undefined,
  work: Pick<LumoWork, "status">[],
) {
  if (!parent) return;
  const statuses = [parent.status, ...work.map((item) => item.status)];
  if (statuses.includes("approval"))
    return { state: "approval", label: "待你处理", description: "Lumo 管家等待你处理授权" };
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
  if (["error", "failed", "interrupted"].includes(status)) return "执行失败";
  if (status === "cancelled") return "已停止";
  if (status === "approval") return "待你处理";
  if (status === "stopping") return "停止中";
  if (status === "paused") return "已暂停";
  if (status === "idle") return "未开始";
  return "排队中";
}
