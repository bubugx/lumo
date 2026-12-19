import {
  taskInboxWorkspaceIds,
  type TaskInboxDraft,
  type TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import type { Agent, Detection, Profile, Session, Workspace } from "./types";

type ExecutionContext = {
  agents: (Pick<Agent, "id" | "command"> & Partial<Pick<Agent, "protocol">>)[];
  detections: Pick<Detection, "id" | "installed" | "readiness">[];
  workspaces: Pick<Workspace, "id" | "hidden">[];
  profiles: Pick<Profile, "id">[];
  sessions: Pick<Session, "id" | "inboxId">[];
};

/** Keep configured executors visible even while detection is pending or unsuccessful. */
export function taskInboxAgentOptions(
  agents: Pick<Agent, "id" | "name" | "command">[],
  detections: ExecutionContext["detections"],
  detecting = false,
) {
  const detected = new Map(detections.map((entry) => [entry.id, entry]));
  return agents.map((agent) => {
    const detection = detected.get(agent.id);
    const configured = !!agent.command.trim();
    const description = !configured
      ? "未配置启动命令"
      : detection?.installed
        ? detection.readiness === "unavailable"
          ? "当前不可用"
          : detection.readiness === "login_required"
            ? "需要登录"
            : "已安装"
        : !detection && detecting
          ? "检测中…"
          : detection
            ? "未安装"
            : "尚未检测";
    return {
      value: agent.id,
      label: agent.name,
      description,
      disabled: !configured || !detection?.installed || detection.readiness === "unavailable",
    };
  });
}

/** Known missing configuration disables execution before dragging or submitting. */
export function taskInboxExecutionUnavailable(
  draft: Pick<TaskInboxDraft, "agentId" | "workspaceId" | "profileId"> &
    Partial<Pick<TaskInboxDraft, "workspaceIds">> &
    Partial<
      Pick<TaskInboxItem, "id" | "state" | "sessionId" | "controlPending" | "executionLinked">
    >,
  context: ExecutionContext,
) {
  if (draft.controlPending) return "正在停止当前执行，请稍后再继续。";
  const agent = context.agents.find((entry) => entry.id === draft.agentId);
  if (!agent) return "执行器已移除，请重新选择执行器。";
  if (!agent.command.trim()) return "执行器尚未配置启动命令。";
  const detection = context.detections.find((entry) => entry.id === draft.agentId);
  if (!detection?.installed) return "执行器未安装，请先安装或选择其他执行器。";
  if (detection.readiness === "unavailable") return "执行器当前不可用，请在设置中检查。";
  if (
    taskInboxWorkspaceIds(draft).some(
      (id) => !context.workspaces.some((entry) => entry.id === id && !entry.hidden),
    )
  )
    return "关联项目已移除，请重新选择执行项目。";
  if (draft.profileId && !context.profiles.some((entry) => entry.id === draft.profileId))
    return "模型配置已移除，请重新选择模型。";
  if (draft.profileId && agent.protocol === "acp")
    return "当前执行器不支持自定义模型，请重新选择模型或执行器。";
  if (draft.state === "started") {
    const session = context.sessions.find((entry) => entry.id === draft.sessionId);
    if (!session || (session.inboxId !== draft.id && !draft.executionLinked))
      return "关联执行会话暂不可用，无法在其他会话中继续。";
  }
  return "";
}
