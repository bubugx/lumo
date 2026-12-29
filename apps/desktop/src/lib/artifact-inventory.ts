import { call } from "./bridge";

type Query = { cwd: string; sessionId: string; runId: string | null; paths: string[] };
type Entry = { path: string; modified?: number };
const cache = new Map<string, { at: number; result: Promise<Entry[]>; entries?: Entry[] }>();
let active = 0;
const waiting: (() => void)[] = [];

export function cachedArtifactInventory(query: Query, freshOnly = false): Entry[] | undefined {
  const entry = cache.get(JSON.stringify(query));
  // Keep verified cards visible while an expired inventory refreshes, too.
  return entry && (!freshOnly || Date.now() - entry.at < 30000) ? entry.entries : undefined;
}

/** Completed run inventory is stable across chat switches. Bound concurrent IPC
 * and cache only briefly, so external file edits still refresh on later visits. */
export function artifactInventory(query: Query, fresh = false): Promise<Entry[]> {
  if (!query.runId && !query.paths.length) return Promise.resolve([]);
  const key = JSON.stringify(query);
  const previous = cache.get(key);
  if (!fresh && previous && Date.now() - previous.at < 30000) return previous.result;
  const result = new Promise<Entry[]>((resolve, reject) => {
    const start = () => {
      active++;
      void call<Entry[]>("list_session_artifacts", query)
        .then(resolve, reject)
        .finally(() => {
          active--;
          waiting.shift()?.();
        });
    };
    if (active < 2) start();
    else waiting.push(start);
  });
  cache.delete(key);
  cache.set(key, { at: Date.now(), result, entries: previous?.entries });
  while (cache.size > 256) cache.delete(cache.keys().next().value!);
  void result.then(
    (entries) => {
      const current = cache.get(key);
      if (current?.result === result) current.entries = entries;
    },
    () => {
      if (cache.get(key)?.result === result) cache.delete(key);
    },
  );
  return result;
}
