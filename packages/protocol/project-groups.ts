/** Project order is persisted by the host when a task starts; completion never demotes it. */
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
  const visible = workspaces.filter((workspace) => !workspace.hidden);
  const byWorkspace = new Map(visible.map(({ id }) => [id, [] as S[]]));
  const unassigned: S[] = [];
  for (const session of sessions)
    (byWorkspace.get(session.workspaceId) ?? unassigned).push(session);
  const groups = visible.map((workspace) => ({
    workspace,
    sessions: byWorkspace.get(workspace.id)!.sort(compare),
  }));
  groups.sort((a, b) => (b.workspace.pinnedAt || 0) - (a.workspace.pinnedAt || 0));
  return { groups, unassigned: unassigned.sort(compare) };
}
