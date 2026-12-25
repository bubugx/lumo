import type { Agent, ProviderInstance, Snapshot } from "./types";

export const supportsInstances = (agent?: Agent) =>
  !!agent && ["codex", "claude"].includes(agent.id) && ["codex", "claude"].includes(agent.protocol);

/** Provider identity stays stable; an account is a separate, referenced entity. */
export function instanceAgent(
  agent: Agent,
  instances: ProviderInstance[] | undefined,
  instanceId?: string,
): Agent {
  if (!instanceId) return { ...agent, instanceId: undefined };
  const instance = instances?.find((item) => item.id === instanceId && item.agentId === agent.id);
  if (!instance || !supportsInstances(agent))
    throw new Error("所选账号实例已移除或不属于当前 Agent，请重新选择账号。");
  return { ...agent, instanceId: instance.id };
}
export const accountKey = (agentId: string, instanceId?: string | null) =>
  instanceId ? `${agentId}/instance:${instanceId}` : agentId;
export const roleHistoryPrefix = "/role-history-v1/";

export function invalidateInstanceSessions(
  sessions: Snapshot["sessions"],
  agentId: string,
  instanceId?: string,
) {
  const prefix = `${accountKey(agentId, instanceId)}/${instanceId ? "" : "/"}`;
  return sessions.map((session) => ({
    ...session,
    ...(session.agentId === agentId &&
    (session.providerInstanceId || undefined) === instanceId &&
    (!!instanceId || !session.profileId)
      ? { nativeModel: undefined, reasoningEffort: undefined }
      : {}),
    nativeIds: Object.fromEntries(
      Object.entries(session.nativeIds).filter(
        ([key]) => !key.startsWith(prefix) && !key.startsWith(roleHistoryPrefix + prefix),
      ),
    ),
  }));
}

export function validInstances(snapshot: Pick<Snapshot, "providerInstances" | "agents">) {
  const seen = new Set<string>();
  return (snapshot.providerInstances || []).filter((instance) => {
    if (
      !instance ||
      typeof instance.id !== "string" ||
      !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(instance.id) ||
      typeof instance.name !== "string" ||
      !instance.name.trim() ||
      instance.name.length > 80 ||
      !snapshot.agents.some((agent) => agent.id === instance.agentId && supportsInstances(agent)) ||
      seen.has(instance.id)
    )
      return false;
    seen.add(instance.id);
    return true;
  });
}
