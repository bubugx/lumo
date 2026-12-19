import { call } from "./bridge";
import type { Message } from "./types";

type Changes = NonNullable<Message["fileChanges"]>;
type GitFile = Changes[number] & { stamp?: string; fingerprint?: string };
type Listener = (files: GitFile[]) => void;
const watchers = new Map<
  string,
  { listeners: Set<Listener>; timer: ReturnType<typeof setInterval> }
>();

function readChanges(cwd: string) {
  return call<{ files: GitFile[] }>("git_changes", { cwd }).catch(() => null);
}

function subscribe(cwd: string, listener: Listener) {
  let watcher = watchers.get(cwd);
  if (!watcher) {
    const listeners = new Set<Listener>();
    let reading = false;
    const timer = setInterval(async () => {
      if (reading) return;
      reading = true;
      // Runs joining mid-read need a sample taken after their own baseline.
      const current = [...listeners];
      const result = await readChanges(cwd);
      reading = false;
      if (!result?.files) return;
      for (const notify of current) {
        if (!listeners.has(notify)) continue;
        try {
          notify(result.files);
        } catch {
          // One failed preview must not suppress other runs or their final captures.
        }
      }
    }, 4000);
    watcher = { listeners, timer };
    watchers.set(cwd, watcher);
  }
  const { listeners, timer } = watcher;
  listeners.add(listener);
  return () => {
    if (listeners.delete(listener) && !listeners.size) {
      clearInterval(timer);
      watchers.delete(cwd);
    }
  };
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
      if (initial?.files) return subscribe(cwd, (files) => update(changes(files)));
    },
    async finish() {
      // Never reuse a poll that started before the terminal event.
      const result = await readChanges(cwd);
      return result?.files && changes(result.files);
    },
  };
}
