import { roleHistoryPrefix } from "./provider-instances";
import type { Snapshot } from "./types";

const codeKey = (key: string) =>
  key.startsWith("kimi/")
    ? "kimi-code/" + key.slice(5)
    : key.startsWith(roleHistoryPrefix + "kimi/")
      ? roleHistoryPrefix + "kimi-code/" + key.slice(roleHistoryPrefix.length + 5)
      : key;

/** The old default `kimi acp` was Code CLI. Its saved IDs must never reach chat. */
export function upgradeKimiSessions(saved: Snapshot): Snapshot {
  const legacy = saved.agents.find((agent) => agent.id === "kimi");
  if (
    !legacy ||
    legacy.protocol !== "acp" ||
    legacy.command !== "kimi" ||
    legacy.args.length !== 1 ||
    legacy.args[0] !== "acp"
  )
    return saved;
  const code = saved.agents.find((agent) => agent.id === "kimi-code");
  // A separately configured Code connection may belong to a different account.
  if (
    code &&
    (code.protocol !== legacy.protocol ||
      code.command !== legacy.command ||
      JSON.stringify(code.args) !== JSON.stringify(legacy.args) ||
      Object.keys({ ...code.env, ...legacy.env }).some(
        (key) => code.env?.[key] !== legacy.env?.[key],
      ))
  )
    return saved;
  let changed = false;
  const roles = new Set<string>();
  const sessions = saved.sessions.map((session) => {
    const entries = Object.entries(session.nativeIds);
    const moved = new Map(
      entries.filter(([key, id]) => codeKey(key) !== key && id && !id.startsWith("kimi-desktop:")),
    );
    if (!moved.size) return session;
    // Retain both identities for an already mixed session; never replace a newer thread.
    if (
      [...moved].some(
        ([key, id]) => session.nativeIds[codeKey(key)] && session.nativeIds[codeKey(key)] !== id,
      )
    )
      return session;
    changed = true;
    const latest = session.messages.findLast(
      (message) =>
        message.nativeKey &&
        codeKey(message.nativeKey) !== message.nativeKey &&
        session.nativeIds[message.nativeKey],
    );
    const usesCli = latest?.nativeKey
      ? moved.has(latest.nativeKey)
      : !entries.some(([key, id]) => codeKey(key) !== key && id.startsWith("kimi-desktop:"));
    // Update metadata in place so unopened compressed history pages stay lazy.
    for (const message of [...session.messages, ...(session.queuedMessages || [])]) {
      if (!message.nativeKey || !moved.has(message.nativeKey)) continue;
      message.nativeKey = codeKey(message.nativeKey);
      if (message.agentId === "kimi") message.agentId = "kimi-code";
      if (message.roleId) roles.add(message.roleId);
    }
    return {
      ...session,
      agentId: session.agentId === "kimi" && usesCli ? "kimi-code" : session.agentId,
      nativeIds: Object.fromEntries(
        entries.map(([key, id]) => [moved.has(key) ? codeKey(key) : key, id]),
      ),
    };
  });
  if (!changed) return saved;
  return {
    ...saved,
    sessions,
    agents: code
      ? saved.agents
      : [
          ...saved.agents,
          {
            ...legacy,
            id: "kimi-code",
            name: "Kimi Code",
            description: "Kimi Code · MCP 与 Skill",
          },
        ],
    roles: saved.roles.map((role) =>
      role.agentId === "kimi" && roles.has(role.id) ? { ...role, agentId: "kimi-code" } : role,
    ),
  };
}
