import type { RemoteModelOptions } from "./remote-types";
import { isReasoningEffort, usesCursorModelVariants } from "./reasoning-effort";

export type ModelScope = {
  deviceId: string;
  agentId: string;
  providerInstanceId?: string;
  workspaceId?: string;
  sessionId?: string;
  reasoningModel?: string;
};
const cursorVariants = "cli-model-variants";
export const modelScopeKey = (scope: ModelScope) => {
  const cursor = usesCursorModelVariants(scope.agentId);
  return JSON.stringify([
    scope.deviceId,
    scope.agentId,
    scope.providerInstanceId || "",
    cursor ? "" : scope.workspaceId || "",
    cursor ? "" : scope.sessionId || "",
    ...(cursor ? [cursorVariants] : scope.reasoningModel ? [scope.reasoningModel] : []),
  ]);
};
const freshFor = 5 * 60_000;
const storageKey = "lumo.remote-model-catalogs.v1";
const maxCatalogs = 32;
type Entry = { at: number; catalog: RemoteModelOptions; live?: boolean };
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
          .filter((effort) => effort && isReasoningEffort(effort.reasoningEffort))
          .slice(0, 32)
          .map(({ reasoningEffort }) => ({ reasoningEffort }))
      : undefined,
    native: value.native.map((item) => ({
      id: item.id,
      name: item.name,
      isDefault: item.isDefault === true,
      supportedReasoningEfforts: item.supportedReasoningEfforts
        ?.filter((effort) => effort && isReasoningEffort(effort.reasoningEffort))
        .slice(0, 32)
        .map((effort) => ({
          reasoningEffort: effort.reasoningEffort,
          label: typeof effort.label === "string" ? effort.label.slice(0, 100) : undefined,
          description:
            typeof effort.description === "string" ? effort.description.slice(0, 200) : undefined,
        })),
      defaultReasoningEffort: isReasoningEffort(item.defaultReasoningEffort)
        ? item.defaultReasoningEffort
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
  const pending = new Map<string, { task: Promise<RemoteModelOptions>; force: boolean }>();
  const generations = new Map<string, number>();
  let restored: Promise<void> | undefined;
  let writes = Promise.resolve();
  const fresh = (entry: Entry | undefined) => !!entry?.live && clock() - entry.at < freshFor;
  const restore = () =>
    (restored ??= (async () => {
      try {
        const values: unknown = JSON.parse((await storage?.getItem(storageKey)) || "[]");
        if (!Array.isArray(values)) return;
        for (const value of values.slice(-maxCatalogs)) {
          try {
            const [key, entry] = value;
            const scope = JSON.parse(key);
            if (
              !Array.isArray(scope) ||
              (scope.length !== 5 && scope.length !== 6) ||
              !scope.every((part) => typeof part === "string") ||
              generations.has(scope[0]) ||
              !Number.isFinite(entry.at) ||
              entry.at > clock()
            )
              continue;
            const [deviceId, agentId, providerInstanceId] = scope;
            const cursor = usesCursorModelVariants(agentId);
            if (cursor && scope[5] !== cursorVariants) continue;
            const restoredKey = cursor
              ? modelScopeKey({ deviceId, agentId, providerInstanceId })
              : key;
            if ((entries.get(restoredKey)?.at ?? -Infinity) > entry.at) continue;
            const catalog = normalize(entry.catalog);
            if (!catalog.error) entries.set(restoredKey, { at: entry.at, catalog });
          } catch {
            /* Ignore an invalid stored catalog independently. */
          }
        }
      } catch {
        /* Storage availability must not block model selection. */
      }
    })());
  const persist = () => {
    if (!storage) return;
    writes = writes
      .then(restore)
      .then(() =>
        storage.setItem(
          storageKey,
          JSON.stringify([...entries].map(([key, { at, catalog }]) => [key, { at, catalog }])),
        ),
      )
      .catch(() => {});
  };
  const cache = {
    restore,
    peek: (scope: ModelScope) => entries.get(modelScopeKey(scope))?.catalog,
    load(scope: ModelScope, force = false): Promise<RemoteModelOptions> {
      const key = modelScopeKey(scope);
      const running = pending.get(key);
      const generation = generations.get(scope.deviceId) || 0;
      const checkAuthorization = () => {
        if ((generations.get(scope.deviceId) || 0) !== generation)
          throw Error("设备授权已变化，请重新连接后读取模型");
      };
      if (running) {
        if (!force || running.force) return running.task;
        // A background request can reuse the host's catalog. An explicit
        // refresh still needs a live discovery once that request has finished.
        const refresh = () => {
          checkAuthorization();
          return cache.load(scope, true);
        };
        return running.task.then(refresh, refresh);
      }
      const task = restore()
        .then(async () => {
          checkAuthorization();
          const previous = entries.get(key);
          if (!force && previous && fresh(previous)) return previous.catalog;
          const catalog = normalize(await request(scope, force));
          checkAuthorization();
          // A failed discovery can still provide custom profiles, but must not
          // erase a usable native catalog or extend its freshness.
          if (catalog.error)
            return { ...catalog, native: previous?.catalog.native || catalog.native };
          entries.delete(key);
          if (entries.size >= maxCatalogs) entries.delete(entries.keys().next().value!);
          entries.set(key, { at: clock(), catalog, live: true });
          persist();
          return catalog;
        })
        .finally(() => {
          if (pending.get(key)?.task === task) pending.delete(key);
        });
      pending.set(key, { task, force });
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
  return cache;
}
