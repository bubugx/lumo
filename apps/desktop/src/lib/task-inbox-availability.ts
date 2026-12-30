import { t } from "./i18n";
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

export function taskInboxAgentOptions(
  agents: Pick<Agent, "id" | "name" | "command">[],
  detections: ExecutionContext["detections"],
) {
  const detected = new Map(detections.map((entry) => [entry.id, entry]));
  return agents.flatMap((agent) => {
    const detection = detected.get(agent.id);
    if (!detection?.installed) return [];
    const configured = !!agent.command.trim();
    const unavailable = detection.readiness === "unavailable";
    const description = !configured
      ? t("未配置启动命令", "Launch command missing")
      : unavailable
        ? t("当前不可用", "Unavailable")
        : detection.readiness === "login_required"
          ? t("CLI 账号未登录", "CLI signed out")
          : t("已安装", "Installed");
    return [
      { value: agent.id, label: agent.name, description, disabled: !configured || unavailable },
    ];
  });
}

/** Known missing configuration disables execution before dragging or submitting. */
export function taskInboxExecutionUnavailable(
  draft: Pick<TaskInboxDraft, "agentId" | "workspaceId" | "profileId"> &
    Partial<Pick<TaskInboxDraft, "workspaceIds">> &
    Partial<
      Pick<
        TaskInboxItem,
        | "id"
        | "state"
        | "sessionId"
        | "controlPending"
        | "executionLinked"
        | "executionSessionMissing"
      >
    >,
  context: ExecutionContext,
) {
  if (draft.controlPending)
    return t(
      "正在停止当前执行，请稍后再继续。",
      "The current run is stopping. Try again in a moment.",
    );
  const agent = context.agents.find((entry) => entry.id === draft.agentId);
  if (!agent)
    return t("执行器已移除，请重新选择执行器。", "The agent was removed. Select another agent.");
  if (!agent.command.trim())
    return t("执行器尚未配置启动命令。", "This agent has no launch command.");
  const detection = context.detections.find((entry) => entry.id === draft.agentId);
  if (!detection?.installed)
    return t(
      "执行器未安装，请先安装或选择其他执行器。",
      "Install this agent or select another one.",
    );
  if (detection.readiness === "unavailable")
    return t(
      "执行器当前不可用，请在设置中检查。",
      "This agent is unavailable. Check it in Settings.",
    );
  if (
    taskInboxWorkspaceIds(draft).some(
      (id) => !context.workspaces.some((entry) => entry.id === id && !entry.hidden),
    )
  )
    return t(
      "关联项目已移除，请重新选择执行项目。",
      "The linked project was removed. Select a project.",
    );
  if (draft.profileId && !context.profiles.some((entry) => entry.id === draft.profileId))
    return t(
      "模型配置已移除，请重新选择模型。",
      "The model configuration was removed. Select a model.",
    );
  if (draft.profileId && agent.protocol === "acp")
    return t(
      "当前执行器不支持自定义模型，请重新选择模型或执行器。",
      "This agent does not support custom models. Choose a different model or agent.",
    );
  if (draft.state === "started") {
    const session = context.sessions.find((entry) => entry.id === draft.sessionId);
    if (!session && draft.executionLinked && draft.executionSessionMissing) return "";
    if (!session || (session.inboxId !== draft.id && !draft.executionLinked))
      return t(
        "关联执行会话暂不可用，无法在其他会话中继续。",
        "The linked run is unavailable and cannot continue in another chat.",
      );
  }
  return "";
}
