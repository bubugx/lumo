import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "./bridge";
import type { Message } from "./types";

type Changes = NonNullable<Message["fileChanges"]>;
type GitFile = Changes[number] & { stamp?: string; fingerprint?: string };
export type GitChanges = { files: GitFile[]; branch: string };
type Listener = (changes: GitChanges) => void;
const watchers = new Map<
  string,
  { listeners: Set<Listener>; ready: Promise<(() => void) | undefined> }
>();

function readChanges(cwd: string, fresh = false) {
  return call<GitChanges | null>("git_changes", {
    cwd,
    ...(fresh ? { fresh: true } : { cachedOnly: true }),
  }).catch(() => null);
}

export async function watchGitChanges(cwd: string, listener: Listener) {
  if (!desktop) return;
  let watcher = watchers.get(cwd);
  if (!watcher) {
    const listeners = new Set<Listener>();
    let reading = false;
    let pending = false;
    const ready = listen<{ cwd: string }>("git-changes-observed", async ({ payload }) => {
      if (payload.cwd !== cwd) return;
      pending = true;
      if (reading) return;
      reading = true;
      try {
        while (pending && listeners.size) {
          pending = false;
          // Runs joining mid-read need a sample after their own baseline.
          const current = [...listeners];
          const result = await readChanges(cwd);
          if (!result?.files) continue;
          for (const notify of current) {
            if (!listeners.has(notify)) continue;
            try {
              notify(result);
            } catch {
              // A failed preview must not suppress other subscribers.
            }
          }
        }
      } finally {
        reading = false;
      }
    }).catch(() => undefined);
    watcher = { listeners, ready };
    watchers.set(cwd, watcher);
  }
  const { listeners, ready } = watcher;
  listeners.add(listener);
  const off = await ready;
  const unsubscribe = () => {
    if (listeners.delete(listener) && !listeners.size) {
      off?.();
      watchers.delete(cwd);
    }
  };
  if (off) return unsubscribe;
  unsubscribe();
}

const stamp = (f: GitFile) => f.stamp || f.fingerprint || JSON.stringify(f);

export async function runFileChanges(cwd: string) {
  const initial = await call<{ files: GitFile[] }>("git_change_baseline", { cwd }).catch(
    () => null,
  );
  const before = new Map(initial?.files?.map((f) => [f.path, stamp(f)]));
  const changes = (files: GitFile[]) =>
    files
      .filter((f) => before.get(f.path) !== stamp(f))
      .map(({ fingerprint: _fingerprint, stamp: _stamp, ...file }) => file);
  return {
    watch(update: (files: Changes) => void) {
      if (initial?.files) return watchGitChanges(cwd, ({ files }) => update(changes(files)));
    },
    async finish() {
      const result = await readChanges(cwd, true);
      return result?.files && changes(result.files);
    },
  };
}
