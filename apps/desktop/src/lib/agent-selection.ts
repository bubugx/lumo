import type { Session } from "./types";
export type AgentSelection = Pick<
  Session,
  "profileId" | "nativeModel" | "reasoningEffort" | "providerInstanceId"
>;
const key = "lumo.agent-selections.v1";
const lastKey = "lumo.last-agent-selection.v1";
function read(): Record<string, AgentSelection> {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}") || {};
  } catch {
    return {};
  }
}
export function rememberAgentSelection(session: Pick<Session, "agentId"> & AgentSelection) {
  try {
    const { profileId, nativeModel, reasoningEffort, providerInstanceId } = session;
    localStorage.setItem(
      key,
      JSON.stringify({
        ...read(),
        [session.agentId]: { profileId, nativeModel, reasoningEffort, providerInstanceId },
      }),
    );
    localStorage.setItem(lastKey, JSON.stringify(session.agentId));
  } catch {
    /* Unavailable browser storage must not prevent model selection. */
  }
}
export function lastAgentSelection(): (AgentSelection & { agentId: string }) | undefined {
  try {
    const agentId: unknown = JSON.parse(localStorage.getItem(lastKey) || "null");
    if (typeof agentId === "string" && typeof read()[agentId]?.profileId === "string")
      return { agentId, ...agentSelection(agentId) };
  } catch {
    /* Missing preview storage cannot prevent choosing an Agent. */
  }
}
export function agentSelection(agentId: string): AgentSelection {
  const value = read()[agentId];
  return {
    profileId: typeof value?.profileId === "string" ? value.profileId : "",
    nativeModel: typeof value?.nativeModel === "string" ? value.nativeModel : undefined,
    reasoningEffort: typeof value?.reasoningEffort === "string" ? value.reasoningEffort : undefined,
    providerInstanceId:
      typeof value?.providerInstanceId === "string" ? value.providerInstanceId : undefined,
  };
}
