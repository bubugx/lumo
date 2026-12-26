import type { AgentSelection } from "./agent-selection";
import type { Detection, Snapshot } from "./types";
import { supportsInstances } from "./provider-instances";

export type LaunchSelection = AgentSelection & { agentId: string };
export type LaunchState = Pick<Snapshot, "agents" | "profiles" | "providerInstances"> & {
  detections: Detection[];
};
export type LaunchStatus = {
  state: "connected" | "unverified" | "install" | "login" | "configure" | "unavailable";
  reason: string;
};
export const supportsCustomModel = (protocol?: string) =>
  protocol === "codex" || protocol === "claude";

export function detectedLaunchAgents(state: Pick<LaunchState, "agents" | "detections">) {
  const detections = new Map(state.detections.map((item) => [item.id, item]));
  return state.agents.flatMap((agent) => {
    const detection = detections.get(agent.id);
    return detection?.installed ? [{ agent, detection }] : [];
  });
}

/** Detection of a default account never proves another account is authenticated. */
export function inspectLaunchSelection(
  state: LaunchState,
  choice: LaunchSelection,
  accountDetection?: Detection,
): LaunchStatus {
  const agent = state.agents.find((item) => item.id === choice.agentId);
  if (!agent) return { state: "install", reason: "请先连接一个 Agent。" };
  if (
    choice.providerInstanceId &&
    (!supportsInstances(agent) ||
      !state.providerInstances?.some(
        (item) => item.agentId === agent.id && item.id === choice.providerInstanceId,
      ))
  )
    return { state: "configure", reason: "所选账号已移除，请重新选择账号。" };
  const detection = accountDetection || state.detections.find((item) => item.id === agent.id);
  if (!detection?.installed) return { state: "install", reason: `请先安装或检测 ${agent.name}。` };
  if (detection.readiness === "unavailable")
    return { state: "unavailable", reason: detection.detail || "工具暂时无法启动，请检查安装。" };
  if (choice.profileId) {
    const profile = state.profiles.find((item) => item.id === choice.profileId);
    if (!supportsCustomModel(agent.protocol))
      return {
        state: "configure",
        reason: "此 Agent 使用自己的模型配置。自定义 API 请使用 Codex 或 Claude Code。",
      };
    if (!profile?.hasKey || !profile.baseUrl?.trim() || !profile.model?.trim())
      return { state: "configure", reason: "请补齐自定义模型的地址、模型 ID 和 API Key。" };
    return { state: "unverified", reason: "已保存模型配置，实际可用性将在首次任务中确认。" };
  }
  if (choice.providerInstanceId && !accountDetection)
    return { state: "unverified", reason: "请检查所选账号，或通过首次任务确认可用性。" };
  if (detection.readiness === "login_required")
    return { state: "login", reason: detection.detail || "请先连接所选 Agent 的账号。" };
  if (detection.readiness === "ready")
    return { state: "connected", reason: "连接已配置，可以开始第一项任务。" };
  return {
    state: "unverified",
    reason: detection.detail || "实际可用性将在首次任务中确认。",
  };
}

export function canStartLaunch(status: LaunchStatus) {
  return status.state === "connected" || status.state === "unverified";
}

export function recommendedLaunchSelection(
  state: LaunchState,
  saved: Record<string, AgentSelection> = {},
  last?: LaunchSelection,
  suggestProfiles = true,
): LaunchSelection | undefined {
  if (last && canStartLaunch(inspectLaunchSelection(state, last))) return last;
  const candidates = state.agents.flatMap((agent) => {
    const previous = saved[agent.id];
    const choices: LaunchSelection[] = [
      ...(previous ? [{ agentId: agent.id, ...previous }] : []),
      { agentId: agent.id, profileId: "" },
      ...(suggestProfiles && supportsCustomModel(agent.protocol)
        ? state.profiles.map((profile) => ({ agentId: agent.id, profileId: profile.id }))
        : []),
    ];
    const choice = choices.find((item) => canStartLaunch(inspectLaunchSelection(state, item)));
    return choice ? [{ choice, status: inspectLaunchSelection(state, choice) }] : [];
  });
  return (
    candidates.find((item) => item.status.state === "connected")?.choice || candidates[0]?.choice
  );
}

/** Ordinary tasks keep the user's choice; only setup may propose an unused API profile. */
export function defaultLaunchSelection(
  state: LaunchState,
  saved: Record<string, AgentSelection> = {},
  last?: LaunchSelection,
): LaunchSelection | undefined {
  if (last && state.agents.some((agent) => agent.id === last.agentId)) return last;
  return recommendedLaunchSelection(state, saved, undefined, false);
}
