import type { Message, TeamRun, TeamTask } from "./types";
import { t } from "./i18n";

export const workflowGeometry = {
  lane: 224,
  nodeWidth: 196,
  nodeHeight: 118,
  step: 182,
  top: 84,
  inset: 76,
};
export type WorkflowEdge = {
  from: string;
  to: string;
  kind: "dependency" | "dispatch" | "review" | "rework";
};
export type WorkflowNode = {
  task: TeamTask;
  x: number;
  y: number;
  level: number;
};
/** Pure projection of actual dependencies and host-authored handoffs. No synthetic progress or predicted tasks. */
export function teamWorkflow(run: TeamRun, roleIds: string[]) {
  const ids = [...new Set([...roleIds, ...run.tasks.map((t) => t.roleId)])];
  const tasks = new Map(run.tasks.map((t) => [t.id, t]));
  const edges: WorkflowEdge[] = [];
  const seen = new Set<string>();
  let missing = 0;
  for (const task of run.tasks) {
    for (const [sources, handoff] of [
      [task.dependsOn, false],
      [task.handoffFrom || [], true],
    ] as const) {
      for (const from of sources) {
        const source = tasks.get(from),
          key = `${from}\0${task.id}`;
        if (!source) {
          missing++;
          continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({
          from,
          to: task.id,
          kind: !handoff
            ? "dependency"
            : source.phase === "review" && task.phase === "work"
              ? "rework"
              : task.phase === "review"
                ? "review"
                : "dispatch",
        });
      }
    }
    missing +=
      Math.max(0, (task.dependencyCount || 0) - task.dependsOn.length) +
      Math.max(0, (task.handoffCount || 0) - (task.handoffFrom?.length || 0));
  }
  const indegree = new Map(run.tasks.map((t) => [t.id, 0]));
  const next = new Map<string, string[]>(),
    levels = new Map<string, number>();
  for (const edge of edges) {
    indegree.set(edge.to, indegree.get(edge.to)! + 1);
    const list = next.get(edge.from) || [];
    list.push(edge.to);
    next.set(edge.from, list);
  }
  const queue = run.tasks.filter((t) => !indegree.get(t.id)).map((t) => t.id);
  const occupied = new Map<string, number>();
  // Iterative topological traversal remains bounded even for old malformed cyclic snapshots.
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i],
      task = tasks.get(id)!;
    const level = Math.max(levels.get(id) || 0, occupied.get(task.roleId) || 0);
    levels.set(id, level);
    occupied.set(task.roleId, level + 1);
    for (const to of next.get(id) || []) {
      levels.set(to, Math.max(levels.get(to) || 0, level + 1));
      indegree.set(to, indegree.get(to)! - 1);
      if (!indegree.get(to)) queue.push(to);
    }
  }
  const cyclic = queue.length !== run.tasks.length;
  let tail = Math.max(0, ...levels.values());
  for (const t of run.tasks) if (indegree.get(t.id)) levels.set(t.id, ++tail);
  const g = workflowGeometry;
  const nodes: WorkflowNode[] = run.tasks.map((task) => ({
    task,
    level: levels.get(task.id) || 0,
    x: g.inset + ids.indexOf(task.roleId) * g.lane,
    y: g.top + (levels.get(task.id) || 0) * g.step,
  }));
  return {
    roleIds: ids,
    nodes,
    edges,
    cyclic,
    missing,
    steps: [...new Set(nodes.map((n) => n.level))]
      .sort((a, b) => a - b)
      .map((level) => {
        const tasks = nodes.filter((n) => n.level === level).map((n) => n.task);
        return {
          level,
          tasks,
          active: run.status === "active" && tasks.some((t) => t.status === "running"),
          roleCount: new Set(tasks.map((t) => t.roleId)).size,
        };
      }),
    width: Math.max(g.lane, ids.length * g.lane + g.inset * 2),
    height: Math.max(240, g.top + (Math.max(0, ...levels.values()) + 1) * g.step),
  };
}
/** History is grouped from actual messages; no missing tasks or phases are inferred. */
export function teamRoleHistory(messages: Message[], roleId: string, currentRunId: string) {
  const groups = new Map<string, { id: string; title: string; messages: Message[] }>();
  for (const message of messages) {
    if (
      message.role !== "assistant" ||
      message.roleId !== roleId ||
      !message.teamRunId ||
      message.teamRunId === currentRunId
    )
      continue;
    const id = `${message.teamRunId}/${message.teamTaskId || message.id}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, title: message.teamTaskTitle || "先前任务", messages: [] };
      groups.set(id, group);
    }
    group.messages.push(message);
  }
  return [...groups.values()];
}
export function teamTaskMessages(messages: Message[], runId: string, task: TeamTask) {
  return messages.filter(
    (m) =>
      m.role === "assistant" &&
      ((m.teamRunId === runId && m.teamTaskId === task.id) ||
        (m.id === task.messageId && (!m.teamRunId || m.teamRunId === runId))),
  );
}
const teamRunLabels: Record<TeamRun["status"], [string, string]> = {
  active: ["协作进行中", "In progress"],
  paused: ["协作已暂停", "Paused"],
  waiting: ["等待补充", "Waiting for input"],
  complete: ["协作已完成", "Completed"],
  error: ["协作需要处理", "Needs attention"],
};
const teamPhases: Record<TeamTask["phase"], [string, string]> = {
  coordinate: ["汇总与调度", "Coordinating"],
  deliver: ["最终交付", "Delivering"],
  plan: ["规划分工", "Planning"],
  work: ["成员执行", "Running tasks"],
  review: ["交付复核", "Reviewing"],
};

export const teamRunLabel = (status: TeamRun["status"]) => t(...teamRunLabels[status]);
export const teamPhaseLabel = (phase: TeamTask["phase"]) => t(...teamPhases[phase]);
