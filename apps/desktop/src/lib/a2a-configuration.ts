import { sameA2aEndpoint } from "./a2a";
import { call, errorText } from "./bridge";
import { useHub } from "./store";
import type { Agent } from "./types";

export type A2aHeaderPair = [string, string];
export type A2aAuth = { token?: string; headers?: A2aHeaderPair[] };
export type A2aAuthView = { hasToken: boolean; headers: A2aHeaderPair[] };

const pending = new Set<string>();

async function writeA2aAgent(id: string, previous: Agent | undefined, write: () => Promise<void>) {
  if (pending.has(id)) throw Error("A2A 配置正在保存");
  pending.add(id);
  try {
    if (useHub.getState().agents.find((item) => item.id === id) !== previous)
      throw Error("A2A 配置已更新，请重新打开或读取");
    await write();
  } finally {
    pending.delete(id);
  }
}

async function clearA2aAuth(agent: Agent) {
  await call("a2a_save_auth", { agent, token: "", headers: [] }).catch((error) =>
    useHub.getState().notify(`A2A 凭证清理失败：${errorText(error)}`),
  );
}

export function saveA2aAgent(previous: Agent | undefined, agent: Agent, auth: A2aAuth) {
  const { id } = agent;
  return writeA2aAgent(id, previous, async () => {
    const updateAuth = { agent, ...auth };
    await call("a2a_save_auth", { ...updateAuth, validateOnly: true });
    const current = useHub.getState();
    current.update({
      agents: previous
        ? current.agents.map((item) => (item.id === id ? agent : item))
        : [...current.agents, agent],
    });
    try {
      await useHub.getState().save();
      await call("a2a_save_auth", updateAuth);
    } catch (error) {
      const latest = useHub.getState();
      if (latest.agents.find((item) => item.id === id) === agent) {
        latest.update({
          agents: previous
            ? latest.agents.map((item) => (item.id === id ? previous : item))
            : latest.agents.filter((item) => item.id !== id),
        });
        await useHub
          .getState()
          .save()
          .catch((rollbackError) => latest.notify(errorText(rollbackError)));
      }
      throw error;
    }
    if (previous?.a2a && agent.a2a && !sameA2aEndpoint(previous.a2a.url, agent.a2a.url)) {
      await clearA2aAuth(previous);
    }
    void useHub.getState().detect();
  });
}

export function removeA2aAgent(agent: Agent) {
  return writeA2aAgent(agent.id, agent, async () => {
    const current = useHub.getState();
    const index = current.agents.indexOf(agent);
    current.update({ agents: current.agents.filter((item) => item !== agent) });
    try {
      await useHub.getState().save();
    } catch (error) {
      const latest = useHub.getState();
      const agents = [...latest.agents];
      agents.splice(index, 0, agent);
      latest.update({ agents });
      await useHub
        .getState()
        .save()
        .catch((rollbackError) => latest.notify(errorText(rollbackError)));
      throw error;
    }
    if (agent.a2a?.url) await clearA2aAuth(agent);
  });
}
