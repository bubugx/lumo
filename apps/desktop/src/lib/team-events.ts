import type { TeamRun, TeamTask } from "./types";
export interface TeamFrame {
  id: string;
  at: number;
  taskId: string;
  roleId: string;
  title: string;
  phase: TeamTask["phase"];
  status: TeamTask["status"];
  dependsOn: string[];
  dependencyCount?: number;
  handoffFrom?: string[];
  handoffCount?: number;
}
export function recordTeamFrames(
  previous: TeamRun | undefined,
  next: TeamRun,
  at: number,
): TeamFrame[] {
  const frames = previous?.id === next.id ? previous.timeline || [] : [];
  const changed = next.tasks.filter((task) => {
    const old =
      previous?.id === next.id
        ? previous.tasks.find((t) => t.id === task.id)
        : undefined;
    return (
      !old ||
      old.status !== task.status ||
      old.roleId !== task.roleId ||
      old.phase !== task.phase ||
      old.title !== task.title ||
      old.dependencyCount !== task.dependencyCount ||
      old.handoffCount !== task.handoffCount ||
      JSON.stringify(old.dependsOn) !== JSON.stringify(task.dependsOn) ||
      JSON.stringify(old.handoffFrom) !== JSON.stringify(task.handoffFrom)
    );
  });
  return [
    ...frames,
    ...changed.map((task) => ({
      id: `${next.id}:${next.hostRevision ?? next.revision ?? 0}:${at}:${task.id}:${task.status}`,
      at,
      taskId: task.id,
      roleId: task.roleId,
      title: task.title,
      phase: task.phase,
      status: task.status,
      dependsOn: task.dependsOn,
      dependencyCount: task.dependencyCount,
      handoffFrom: task.handoffFrom,
      handoffCount: task.handoffCount,
    })),
  ].slice(-2000);
}
