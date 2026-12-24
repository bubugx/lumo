type Id = string | number;
export type Task = {
  id?: Id;
  roleId: Id;
  status: string;
  title?: string;
  stage?: string;
  waitingReason?: string;
};
export type Snapshot = {
  session: { id?: Id; name: string };
  roles: { id: Id; name: string }[];
  run?: { tasks: Task[] };
};
export function office(snapshot?: Snapshot) {
  const tasks = (snapshot?.run?.tasks ?? [])
    .filter((t) => t.status !== "superseded")
    .map((t) => (t.status === "error" ? { ...t, status: "failed" } : t));
  const byRole = new Map<string, Task[]>();
  for (const t of tasks) {
    const key = String(t.roleId);
    if (!byRole.has(key)) byRole.set(key, []);
    byRole.get(key).push(t);
  }
  const members = (snapshot?.roles ?? []).map((role) => {
    const own = byRole.get(String(role.id)) ?? [];
    const task =
      own.find((t) => t.status === "running") ??
      own.find((t) => t.status === "failed") ??
      own.find((t) => ["waiting", "blocked", "pending", "paused"].includes(t.status)) ??
      own.at(-1);
    return { role, own, task, status: task?.status ?? "idle" };
  });
  return { tasks, members };
}
