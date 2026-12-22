import type { RemoteModelOptions } from "@lumo/protocol/remote-types";

export type ModelScope = {
  deviceId: string;
  agentId: string;
  providerInstanceId?: string;
  workspaceId?: string;
  sessionId?: string;
};
export const modelScopeKey = (scope: ModelScope) =>
  JSON.stringify([
    scope.deviceId,
    scope.agentId,
    scope.providerInstanceId || "",
    scope.workspaceId || "",
    scope.sessionId || "",
  ]);
export const reasoningEffortLabel = (effort: string) =>
  ({
    none: "不使用",
    minimal: "最低",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高",
    ultra: "Ultra",
    persistent: "持续执行",
  })[effort] || effort;
export function selectedReasoningModel(catalog: RemoteModelOptions | undefined, value: string) {
  const model = value.startsWith("custom:")
    ? undefined
    : value.startsWith("native:")
      ? catalog?.native.find((model) => model.id === value.slice(7))
      : catalog?.native.find((model) => model.isDefault);
  if (model?.supportedReasoningEfforts?.length || !catalog?.reasoningEfforts?.length) return model;
  return {
    id: "",
    name: "",
    ...model,
    supportedReasoningEfforts: catalog.reasoningEfforts,
  };
}
const freshFor = 5 * 60_000;
const retainFor = 24 * 60 * 60_000;
const storageKey = "lumo.remote-model-catalogs.v1";
type Entry = { at: number; catalog: RemoteModelOptions };
type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};
function normalize(value: RemoteModelOptions): RemoteModelOptions {
  const valid = (item: { id: string; name: string }) =>
    item &&
    typeof item.id === "string" &&
    item.id.length <= 200 &&
    typeof item.name === "string" &&
    item.name.length <= 200;
  if (
    !value ||
    !Array.isArray(value.native) ||
    value.native.length > 250 ||
    !Array.isArray(value.profiles) ||
    value.profiles.length > 100 ||
    ![...value.native, ...value.profiles].every(valid)
  )
    throw Error("电脑返回的模型列表无效，请刷新后重试");
  return {
    reasoningEfforts: Array.isArray(value.reasoningEfforts)
      ? value.reasoningEfforts
          .filter(
            (effort) =>
              effort &&
              typeof effort.reasoningEffort === "string" &&
              /^[a-z][a-z0-9_-]{0,31}$/.test(effort.reasoningEffort),
          )
          .slice(0, 16)
          .map(({ reasoningEffort }) => ({ reasoningEffort }))
      : undefined,
    native: value.native.map((item) => ({
      id: item.id,
      name: item.name,
      isDefault: item.isDefault === true,
      supportedReasoningEfforts: item.supportedReasoningEfforts
        ?.filter(
          (effort) =>
            effort &&
            typeof effort.reasoningEffort === "string" &&
            /^[a-z][a-z0-9_-]{0,31}$/.test(effort.reasoningEffort),
        )
        .slice(0, 16)
        .map((effort) => ({
          reasoningEffort: effort.reasoningEffort,
          description:
            typeof effort.description === "string" ? effort.description.slice(0, 200) : undefined,
        })),
      defaultReasoningEffort:
        typeof item.defaultReasoningEffort === "string"
          ? item.defaultReasoningEffort.slice(0, 32)
          : undefined,
    })),
    profiles: value.profiles.map(({ id, name }) => ({ id, name })),
    ...(typeof value.error === "string" && value.error ? { error: value.error.slice(0, 500) } : {}),
  };
}
export function createModelCatalogCache(
  request: (scope: ModelScope, refresh: boolean) => Promise<RemoteModelOptions>,
  storage?: Storage,
  clock = Date.now,
) {
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<RemoteModelOptions>>();
  const generations = new Map<string, number>();
  let restored: Promise<void> | undefined;
  let writes = Promise.resolve();
  const current = (key: string) => {
    const entry = entries.get(key);
    if (entry && clock() - entry.at < retainFor) return entry;
    entries.delete(key);
    return undefined;
  };
  const persist = () => {
    if (!storage) return;
    writes = writes
      .catch(() => {})
      .then(() =>
        storage.setItem(
          storageKey,
          JSON.stringify([...entries].filter(([key]) => current(key)).slice(-32)),
        ),
      )
      .catch(() => {});
  };
  const restore = () =>
    (restored ??= (async () => {
      try {
        const values: unknown = JSON.parse((await storage?.getItem(storageKey)) || "[]");
        if (!Array.isArray(values)) return;
        for (const value of values.slice(-32)) {
          try {
            const [key, entry] = value;
            const scope = JSON.parse(key);
            if (
              !Array.isArray(scope) ||
              scope.length !== 5 ||
              !scope.every((part) => typeof part === "string") ||
              generations.has(scope[0]) ||
              !Number.isFinite(entry.at) ||
              entry.at > clock() ||
              clock() - entry.at >= retainFor ||
              entries.has(key)
            )
              continue;
            const catalog = normalize(entry.catalog);
            if (!catalog.error) entries.set(key, { at: entry.at, catalog });
          } catch {
            /* Ignore an invalid stored catalog independently. */
          }
        }
      } catch {
        /* Storage availability must not block model selection. */
      }
    })());
  return {
    restore,
    peek: (scope: ModelScope) => current(modelScopeKey(scope))?.catalog,
    fresh: (scope: ModelScope) => {
      const entry = current(modelScopeKey(scope));
      return !!entry && clock() - entry.at < freshFor;
    },
    load(scope: ModelScope, force = false) {
      const key = modelScopeKey(scope);
      const running = pending.get(key);
      if (running) return running;
      const generation = generations.get(scope.deviceId) || 0;
      const task = restore()
        .then(async () => {
          const previous = current(key);
          if (!force && previous && clock() - previous.at < freshFor) return previous.catalog;
          const catalog = normalize(await request(scope, force));
          if ((generations.get(scope.deviceId) || 0) !== generation)
            throw Error("设备授权已变化，请重新连接后读取模型");
          // A failed discovery can still provide custom profiles, but must not
          // erase a usable native catalog or extend its freshness.
          if (catalog.error)
            return { ...catalog, native: previous?.catalog.native || catalog.native };
          if (!entries.has(key) && entries.size >= 32) entries.delete(entries.keys().next().value!);
          entries.set(key, { at: clock(), catalog });
          persist();
          return catalog;
        })
        .finally(() => {
          if (pending.get(key) === task) pending.delete(key);
        });
      pending.set(key, task);
      return task;
    },
    invalidateDevice(deviceId: string) {
      generations.set(deviceId, (generations.get(deviceId) || 0) + 1);
      for (const key of new Set([...entries.keys(), ...pending.keys()])) {
        if (JSON.parse(key)[0] !== deviceId) continue;
        entries.delete(key);
        pending.delete(key);
      }
      persist();
    },
  };
}
