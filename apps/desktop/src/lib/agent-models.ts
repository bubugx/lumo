import { call } from "./bridge";
import type { Agent, AgentModel } from "./types";

const cache = new Map<string, { items: AgentModel[]; at: number }>();
const pending = new Map<string, Promise<AgentModel[]>>();
const restored = new Map<string, Promise<AgentModel[] | undefined>>();
const storageKey = "lumo.agent-model-catalogs.v1";
let generation = 0;
export function invalidateModelCatalogs() {
  generation++;
  cache.clear();
  pending.clear();
  restored.clear();
  try {
    localStorage.removeItem(storageKey);
  } catch {
    /* unavailable storage */
  }
}
type Catalog = { key: string; at: number; items: AgentModel[] };
// Environment variables may contain credentials. Only a SHA-256 fingerprint
// may leave memory; snapshots contain the model catalog, never Agent config.
async function fingerprint(key: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}
function snapshots(): Catalog[] {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(records)
      ? records
          .filter(
            (r): r is Catalog =>
              r &&
              typeof r.key === "string" &&
              /^[a-f0-9]{64}$/.test(r.key) &&
              Number.isFinite(r.at) &&
              r.at <= Date.now() &&
              Date.now() - r.at < 86400000 &&
              Array.isArray(r.items) &&
              r.items.length <= 500 &&
              r.items.every(
                (m: AgentModel) => m && typeof m.id === "string" && typeof m.name === "string",
              ),
          )
          .slice(-32)
      : [];
  } catch {
    return [];
  }
}
export function restoreModels(key: string): Promise<AgentModel[] | undefined> {
  if (cache.has(key)) return Promise.resolve(cache.get(key)!.items);
  const previous = restored.get(key);
  if (previous) return previous;
  const current = generation;
  const task = fingerprint(key)
    .then((hash) => {
      if (current !== generation) return undefined;
      const snapshot = snapshots().find((r) => r.key === hash);
      // Never replace a catalog that was refreshed while storage was loading.
      if (snapshot && !cache.has(key)) cache.set(key, snapshot);
      return cache.get(key)?.items;
    })
    .catch(() => undefined)
    .finally(() => {
      if (restored.get(key) === task) restored.delete(key);
    });
  restored.set(key, task);
  return task;
}
async function persist(key: string, catalog: { items: AgentModel[]; at: number }) {
  const current = generation;
  try {
    const hash = await fingerprint(key);
    if (current !== generation) return;
    localStorage.setItem(
      storageKey,
      JSON.stringify(
        [...snapshots().filter((r) => r.key !== hash), { key: hash, ...catalog }].slice(-32),
      ),
    );
  } catch {
    /* Private browsing / full storage must not block Agent use. */
  }
}
export const modelCacheKey = (agent: Agent, cwd?: string, reasoningModel?: string) =>
  JSON.stringify([
    agent.id,
    agent.instanceId,
    agent.command,
    agent.args,
    agent.env,
    agent.protocol,
    agent.id === "cursor" && agent.protocol === "acp" ? undefined : cwd,
    agent.protocol === "acp" && agent.id !== "cursor" ? reasoningModel : undefined,
  ]);
export function cachedModels(key: string) {
  return cache.get(key)?.items;
}
export function discoverModels(agent: Agent, cwd?: string, force = false, reasoningModel?: string) {
  const target = agent.protocol === "acp" && agent.id !== "cursor" ? reasoningModel : undefined;
  const key = modelCacheKey(agent, cwd, target);
  const running = pending.get(key);
  if (running) return running;
  const current = generation;
  const task = restoreModels(key)
    .then(() => {
      const previous = cache.get(key);
      if (!force && previous && Date.now() - previous.at < 300000) return previous.items;
      return call<AgentModel[]>("discover_agent_models", { agent, cwd, reasoningModel: target });
    })
    .then((items) => {
      if (current !== generation) return items;
      // Don't extend a restored cache entry's freshness without a real fetch.
      if (cache.get(key)?.items === items) return items;
      const catalog = { items, at: Date.now() };
      cache.set(key, catalog);
      void persist(key, catalog);
      return items;
    })
    .finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
  pending.set(key, task);
  return task;
}
