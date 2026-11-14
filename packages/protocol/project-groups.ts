/** Stable project ordering shared by desktop and mobile. Running sessions promote their whole project. */
export function projectGroups<
  W extends { id: string; name: string; hidden?: boolean; pinnedAt?: number },
  S extends {
    workspaceId: string;
    archivedAt?: number;
    pinnedAt?: number;
    created: number;
  },
>(
  workspaces: W[],
  sessions: S[],
  busy: (session: S) => boolean,
  activity: (session: S) => number = (s) => s.created,
) {
  const compare = (a: S, b: S) =>
    Number(busy(b)) - Number(busy(a)) ||
    (b.pinnedAt || 0) - (a.pinnedAt || 0) ||
    activity(b) - activity(a);
  const groups = workspaces
    .filter((w) => !w.hidden)
    .map((workspace) => ({
      workspace,
      sessions: sessions
        .filter((s) => s.workspaceId === workspace.id)
        .sort(compare),
    }));
  groups.sort(
    (a, b) =>
      (b.workspace.pinnedAt || 0) - (a.workspace.pinnedAt || 0) ||
      Number(b.sessions.some(busy)) - Number(a.sessions.some(busy)),
  );
  const ids = new Set(groups.map((group) => group.workspace.id));
  return {
    groups,
    unassigned: sessions.filter((s) => !ids.has(s.workspaceId)).sort(compare),
  };
}
