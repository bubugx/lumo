import type { Detection, Snapshot } from "./types";
import { instanceAgent } from "./provider-instances";
import { sessionModeBlockReason } from "./sessions";

/** Account changes are explicit and never alter an in-progress conversation. */
export function providerAccountSelection(
  state: Snapshot & { detections?: Detection[] },
  agentId: string,
  instanceId?: string,
): Partial<Snapshot> {
  const agent = state.agents.find((item) => item.id === agentId);
  if (!agent) throw Error("未找到此 Agent。");
  instanceAgent(agent, state.providerInstances, instanceId);
  const affected = state.sessions.filter(
    (session) =>
      session.agentId === agentId &&
      session.mode === "single" &&
      !session.archivedAt &&
      session.providerInstanceId !== instanceId,
  );
  if (affected.some((session) => sessionModeBlockReason(session)))
    throw Error("此 Agent 仍有未结束的任务，请先结束任务再切换账号。");
  const selection = {
    providerInstanceId: instanceId,
    nativeModel: undefined,
    reasoningEffort: undefined,
  };
  const defaultAgentId =
    state.detections?.find(
      (item) =>
        item.installed &&
        state.agents.find((candidate) => candidate.id === item.id)?.protocol !== "a2a",
    )?.id || "codex";
  return {
    sessions: state.sessions.map((session) =>
      affected.includes(session) ? { ...session, ...selection, nativeIds: {} } : session,
    ),
    ...((state.lumoSettings?.agentId || defaultAgentId) === agentId
      ? { lumoSettings: { ...state.lumoSettings, ...selection } }
      : {}),
  };
}
