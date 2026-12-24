import { readdir, lstat } from "node:fs/promises";
import { join, relative, sep, isAbsolute } from "node:path";
export function busy(p, open) {
  return open.some((f) => {
    const local = relative(p, f);
    return local !== ".." && !local.startsWith(".." + sep) && !isAbsolute(local);
  });
}
export async function size(p) {
  const m = await lstat(p);
  if (m.isSymbolicLink()) return 0;
  if (m.isFile()) return m.size;
  let n = 0;
  for (const e of await readdir(p)) n += await size(join(p, e));
  return n;
}
// Named development instances only. Product backup directories may be the
// last reference to archived tool output and never qualify as QA artifacts.
export async function cleanupCandidates(home, open) {
  const candidates = [];
  for (const parent of [
    "Library/WebKit",
    "Library/Caches",
    "Library/Saved Application State",
    ".lumo/instances",
  ]) {
    const base = join(home, parent);
    if (!(await lstat(base).catch(() => null))?.isDirectory()) continue;
    let entries = [];
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch {}
    for (const e of entries) {
      if (!e.isDirectory() || !e.name.startsWith("studio.lumo.qa.")) continue;
      const p = join(base, e.name);
      if (!busy(p, open))
        candidates.push({
          path: p,
          reason: "inactive Lumo QA instance or application cache",
          bytes: await size(p),
        });
    }
  }
  return candidates;
}

export function isRollbackBundle(work, path) {
  const local = relative(work, path);
  if (!local || isAbsolute(local) || local.startsWith(".." + sep)) return false;
  const parts = local.split(sep);
  const name = parts.pop();
  return (
    /^Lumo(?:-.+)?\.app$/i.test(name) &&
    (parts.some((part) => /^(backups|rollback)$/i.test(part)) ||
      /^Lumo-(before|previous)/i.test(name))
  );
}
