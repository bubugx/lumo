export type SidebarOrders = Record<string, string[]>;

export function manualOrder<T>(items: T[], getId: (item: T) => string, order?: string[]) {
  if (!order?.length) return items;
  const positions = new Map(order.map((id, index) => [id, index]));
  return [...items].sort(
    (a, b) => (positions.get(getId(a)) ?? order.length) - (positions.get(getId(b)) ?? order.length),
  );
}

/** Saved drag order still applies within the running and remaining groups. */
export function orderProjectSessions<S extends { id: string; busy: boolean }>(
  sessions: S[],
  order?: string[],
) {
  const ordered = manualOrder(sessions, (session) => session.id, order);
  return [
    ...ordered.filter((session) => session.busy),
    ...ordered.filter((session) => !session.busy),
  ];
}

/** Remember the displayed order while tasks run, so completion cannot restore
 * the stale drag order. Leave inactive projects and their preferences alone. */
export function retainRunningSessionOrders<S extends { id: string; busy: boolean }>(
  scopes: ReadonlyMap<string, S[]>,
  orders: SidebarOrders,
): SidebarOrders {
  let next = orders;
  for (const [scope, sessions] of scopes) {
    if (!sessions.some((session) => session.busy)) continue;
    const order = orderProjectSessions(sessions, orders[scope]).map((session) => session.id);
    if (
      order.length === orders[scope]?.length &&
      order.every((id, index) => id === orders[scope][index])
    )
      continue;
    if (next === orders) next = { ...orders };
    next[scope] = order;
  }
  return next;
}

export function moveVisibleIds(order: string[], visible: string[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= visible.length || to >= visible.length || from === to) {
    return order;
  }
  const reordered = [...visible];
  reordered.splice(to, 0, reordered.splice(from, 1)[0]);
  const present = new Set(visible);
  let index = 0;
  return order.map((id) => (present.has(id) ? reordered[index++] : id));
}
