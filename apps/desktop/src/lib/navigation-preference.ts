type Navigation = { activeSession: string; activeWorkspace: string };
const key = "lumo.workbench.navigation.v1";

/** Keep navigation out of the large durable transcript IPC. A full save still
 * includes the current selection; this small override restores later clicks. */
export function rememberNavigation(value: Navigation) {
  try {
    // Callers pass the store structurally. Never serialize that object itself:
    // it also contains every conversation and potentially hundreds of MB of logs.
    localStorage.setItem(key, JSON.stringify({ activeSession: value.activeSession, activeWorkspace: value.activeWorkspace }));
  } catch { /* Storage may be unavailable. */ }
}
export function restoreNavigation(state: Navigation & {
  sessions: { id: string; workspaceId: string }[];
  workspaces: { id: string }[];
}): Navigation | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null") as Navigation | null;
    if (!value || !state.workspaces.some(w => w.id === value.activeWorkspace)) return;
    if (value.activeSession && !state.sessions.some(s => s.id === value.activeSession && s.workspaceId === value.activeWorkspace)) return;
    return { activeSession: value.activeSession, activeWorkspace: value.activeWorkspace };
  } catch { return; }
}
