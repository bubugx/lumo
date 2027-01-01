import { chineseCopy, type Translate } from "./localization.ts";

export type ExecutionSite = {
  runId?: string;
  directory?: string;
  additionalDirectories: string[];
  isolation: "project" | "worktree" | "directory" | "custom" | "unknown";
  locationSource?: "launch" | "queue" | "workspace";
  verification?: {
    status: string;
    at: number;
    source: "run" | "queue" | "control";
    detail?: string;
  };
};

export function executionIsolationLabel(
  isolation: ExecutionSite["isolation"],
  t: Translate = chineseCopy,
): string {
  switch (isolation) {
    case "project":
      return t("共享项目目录", "Shared project directory");
    case "worktree":
      return t("独立 Git 工作副本", "Separate Git worktree");
    case "directory":
      return t("独立目录", "Standalone directory");
    case "custom":
      return t("自定义目录", "Custom directory");
    default:
      return t("隔离方式待核实", "Isolation unverified");
  }
}

export function executionVerificationStatus(
  status: string,
  t: Translate = chineseCopy,
  source?: NonNullable<ExecutionSite["verification"]>["source"],
): string {
  if (status === "running" && source === "queue") return t("准备执行", "Preparing");
  switch (status) {
    case "queued":
      return t("已进入宿主队列", "Queued on host");
    case "accepted":
      return t("宿主已受理", "Accepted by host");
    case "preparing":
    case "starting":
      return t("准备执行", "Preparing");
    case "thinking":
    case "running":
      return t("执行中", "Running");
    case "approval":
    case "permission":
      return t("等待授权", "Awaiting authorization");
    case "question":
      return t("等待回答", "Awaiting an answer");
    case "waiting":
    case "paused":
      return t("等待继续", "Waiting to resume");
    case "completed":
    case "succeeded":
      return t("本轮执行完成", "Run completed");
    case "failed":
    case "error":
      return t("本轮执行失败", "Run failed");
    case "interrupted":
      return t("执行中断", "Run interrupted");
    case "cancelled":
      return t("本轮已取消", "Run cancelled");
    case "stopping":
      return t("等待宿主确认停止", "Waiting for confirmed stop");
    case "stopped":
      return t("宿主已确认停止", "Host confirmed the stop");
    case "stop-unconfirmed":
    case "stop_unknown":
      return t("停止结果待核实", "Stop outcome unverified");
    default:
      return t("执行状态待核实", "Execution status unverified");
  }
}
