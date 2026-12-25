import { call } from "./bridge";
import { usesCursorModelVariants } from "@lumo/protocol/reasoning-effort";
import type { Agent, AgentModel } from "./types";

type Entry = { items: AgentModel[]; checkedAt?: number };
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<AgentModel[]>>();
const restored = new Map<string, Promise<AgentModel[] | undefined>>();
const storageKey = "lumo.agent-model-catalogs.v1";
const freshFor = 5 * 60_000;
let generation = 0;
export const modelCatalogGeneration = () => generation;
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
      if (snapshot && !cache.has(key)) cache.set(key, { items: snapshot.items });
      return cache.get(key)?.items;
    })
    .catch(() => undefined)
    .finally(() => {
      if (restored.get(key) === task) restored.delete(key);
    });
  restored.set(key, task);
  return task;
}
async function persist(key: string, items: AgentModel[], at: number) {
  const current = generation;
  try {
    const hash = await fingerprint(key);
    if (current !== generation || cache.get(key)?.items !== items) return;
    localStorage.setItem(
      storageKey,
      JSON.stringify(
        [...snapshots().filter((r) => r.key !== hash), { key: hash, items, at }].slice(-32),
      ),
    );
  } catch {
    /* Private browsing / full storage must not block Agent use. */
  }
}
export function modelCacheKey(agent: Agent, cwd?: string, reasoningModel?: string) {
  const cursor = agent.protocol === "acp" && usesCursorModelVariants(agent.id);
  return JSON.stringify([
    agent.id,
    agent.instanceId,
    agent.command,
    agent.args,
    agent.env,
    agent.protocol,
    cursor ? undefined : cwd,
    cursor ? "cli-model-variants" : agent.protocol === "acp" ? reasoningModel : undefined,
  ]);
}
export function cachedModels(key: string) {
  return cache.get(key)?.items;
}
export function discoverModels(agent: Agent, cwd?: string, force = false, reasoningModel?: string) {
  const target =
    agent.protocol === "acp" && !usesCursorModelVariants(agent.id) ? reasoningModel : undefined;
  const key = modelCacheKey(agent, cwd, target);
  const running = pending.get(key);
  if (running) return running;
  const previous = cache.get(key);
  if (!force && previous?.checkedAt !== undefined && Date.now() - previous.checkedAt < freshFor)
    return Promise.resolve(previous.items);
  const current = generation;
  const checkAccount = () => {
    if (current !== generation) throw Error("账号已变化，请重新读取模型列表");
  };
  const task = restoreModels(key)
    .then(async () => {
      checkAccount();
      const items = await call<AgentModel[]>("discover_agent_models", {
        agent,
        cwd,
        reasoningModel: target,
      });
      checkAccount();
      const checkedAt = Date.now();
      cache.set(key, { items, checkedAt });
      void persist(key, items, checkedAt);
      return items;
    })
    .finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
  pending.set(key, task);
  return task;
}
