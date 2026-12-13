export const labels = {
  visual_design: "视觉设计",
  ui_implementation: "界面实现",
  visual_review: "视觉验收",
  pending: "等待任务",
  running: "专注工作",
  completed: "已完成",
  error: "需要帮助",
  cancelled: "已暂停",
  superseded: "已调整",
  idle: "休息中",
  active: "协作中",
  paused: "已暂停",
  waiting: "等待补充",
  complete: "已完成",
  plan: "规划",
  work: "执行",
  review: "评审",
  coordinate: "交流",
  deliver: "交付",
};
export const colors = ["#e2b77e", "#a6bdb0", "#bcaace", "#e1a8a1", "#9db9cf", "#d0c184"];
export const kindLabels = {
  general: "综合任务",
  development: "开发任务",
  presentation: "演示文稿",
};
export const complexityLabels = { simple: "简单", standard: "常规", complex: "复杂" };
export function pipelineFor(view) {
  const tasks = (view.run?.tasks || []).filter((t) => t.status !== "superseded");
  return ["plan", "work", "coordinate", "review", "deliver"].map((phase) => {
    const items = tasks.filter((t) => t.phase === phase),
      completed = items.filter((t) => t.status === "completed").length;
    return {
      phase,
      label: {
        plan: "规划选人",
        work: "分工执行",
        coordinate: "汇总整合",
        review: "独立复核",
        deliver: "总结交付",
      }[phase],
      status: items.some((t) => t.status === "running")
        ? "running"
        : items.some((t) => t.status === "pending")
          ? "pending"
          : items.length && completed === items.length
            ? "completed"
            : "idle",
      completed,
      total: items.length,
    };
  });
}
export function framesFor(data) {
  if (data.run?.timeline?.length) return [...data.run.timeline].sort((a, b) => a.at - b.at);
  return (data.run?.tasks || [])
    .flatMap((task) => {
      const messages = data.messages.filter((m) => m.taskId === task.id);
      if (!messages.length) return [];
      const start = Math.min(...messages.map((m) => m.time));
      const end = Math.max(...messages.map((m) => m.finishedAt || 0));
      const base = {
        taskId: task.id,
        roleId: task.roleId,
        title: task.title,
        phase: task.phase,
        dependsOn: task.dependsOn,
        dependencyCount: task.dependencyCount,
        handoffFrom: task.handoffFrom,
        handoffCount: task.handoffCount,
      };
      return [
        { ...base, id: task.id + ":start", at: start, status: "running" },
        ...(end >= start && task.status !== "running"
          ? [{ ...base, id: task.id + ":end", at: end, status: task.status }]
          : []),
      ];
    })
    .sort((a, b) => a.at - b.at);
}
export function replayTeam(run, frames, cursor) {
  const seen = new Map();
  for (const frame of frames.slice(0, cursor + 1))
    seen.set(frame.taskId, {
      id: frame.taskId,
      roleId: frame.roleId,
      title: frame.title,
      phase: frame.phase,
      status: frame.status,
      dependsOn: frame.dependsOn || [],
      dependencyCount: frame.dependencyCount,
      handoffFrom: frame.handoffFrom || [],
      handoffCount: frame.handoffCount,
    });
  const coordinator = [...seen.values()]
    .reverse()
    .find((t) => ["plan", "coordinate", "deliver"].includes(t.phase))?.roleId;
  return {
    id: run.id,
    coordinatorId: coordinator,
    status: "active",
    tasks: [...seen.values()],
    artifacts: [],
  };
}
export function timelineFor(data) {
  const frames = framesFor(data).map((f) => ({ ...f, kind: "task" }));
  const messages = data.messages.flatMap((m) => {
    const ids = new Set(m.mentionIds || []);
    for (const role of data.roles) {
      const escaped = role.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (
        new RegExp(
          "(^|[\\s，,：:；;。！？!?])@" + escaped + "(?=$|[\\s，,：:；;。！？!?])",
          "u",
        ).test(m.text || "")
      )
        ids.add(role.id);
    }
    return ids.size
      ? [
          {
            id: "mention:" + m.id,
            kind: "mention",
            at: m.finishedAt || m.time,
            roleId: m.roleId,
            to: [...ids],
            title: `${m.name || "用户"} 向 ${[...ids].map((id) => data.roles.find((r) => r.id === id)?.name || "成员").join("、")} 发起交流`,
            messageId: m.id,
          },
        ]
      : [];
  });
  return [...frames, ...messages].sort((a, b) => a.at - b.at);
}
export function stateAt(data, events, cursor) {
  if (cursor === null)
    return { ...data, event: events.at(-1), frames: framesFor(data), historical: false };
  const end = Math.max(0, Math.min(cursor, events.length - 1)),
    event = events[end];
  if (!event)
    return {
      ...data,
      roles: data.run?.selectionMode === "auto" ? [] : data.roles,
      run: data.run ? { id: data.run.id, tasks: [], artifacts: [] } : null,
      messages: [],
      activities: [],
      frames: [],
      asOf: 0,
      historical: true,
    };
  const seen = events.slice(0, end + 1).filter((e) => e.kind === "task");
  const run = data.run ? replayTeam(data.run, seen, seen.length - 1) : null;
  const messages = data.messages
    .filter((m) => m.time <= event.at)
    .map((m) =>
      m.role === "user" || (m.finishedAt && m.finishedAt <= event.at)
        ? m
        : { ...m, text: "此时输出尚未完成", tools: [], finishedAt: undefined, status: "thinking" },
    );
  const roles =
    data.run?.selectionMode === "auto"
      ? data.roles.filter((r) => run?.tasks.some((t) => t.roleId === r.id))
      : data.roles;
  return {
    ...data,
    roles,
    run,
    messages,
    activities: [],
    frames: seen,
    asOf: event.at,
    event,
    historical: true,
  };
}
export function roleState(view, id) {
  const tasks = view.run?.tasks.filter((t) => t.roleId === id && t.status !== "superseded") || [];
  const task =
    tasks.find((t) => t.status === "running") ||
    tasks.find((t) => t.status === "error") ||
    tasks.find((t) => t.status === "pending") ||
    tasks.at(-1);
  const live = !view.historical && view.activities.find((a) => a.roleId === id);
  const state = live?.state || (view.run?.status === "paused" ? "paused" : task?.status || "idle");
  return {
    tasks,
    task,
    state,
    label: live?.label || labels[state] || state,
    detail: live?.detail || task?.title || "随时准备加入协作",
    working: ["running", "thinking", "working", "connecting"].includes(state),
  };
}
