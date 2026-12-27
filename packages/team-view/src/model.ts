import { uiText } from "@lumo/ui/locale";
export const labels = {
  get visual_design() {
    return uiText("视觉设计", "Visual design");
  },
  get ui_implementation() {
    return uiText("界面实现", "Interface implementation");
  },
  get visual_review() {
    return uiText("视觉验收", "Visual acceptance");
  },
  get pending() {
    return uiText("等待任务", "Awaiting task");
  },
  get running() {
    return uiText("专注工作", "Working");
  },
  get completed() {
    return uiText("已完成", "Completed");
  },
  get error() {
    return uiText("需要帮助", "Needs help");
  },
  get cancelled() {
    return uiText("已暂停", "Paused");
  },
  get superseded() {
    return uiText("已调整", "Revised");
  },
  get idle() {
    return uiText("休息中", "Resting");
  },
  get active() {
    return uiText("协作中", "Collaborating");
  },
  get paused() {
    return uiText("已暂停", "Paused");
  },
  get waiting() {
    return uiText("等待补充", "Awaiting input");
  },
  get complete() {
    return uiText("已完成", "Completed");
  },
  get plan() {
    return uiText("规划", "Planning");
  },
  get work() {
    return uiText("执行", "Execution");
  },
  get review() {
    return uiText("评审", "Review");
  },
  get coordinate() {
    return uiText("交流", "Messages");
  },
  get deliver() {
    return uiText("交付", "Delivery");
  },
};
export const colors = ["#e2b77e", "#a6bdb0", "#bcaace", "#e1a8a1", "#9db9cf", "#d0c184"];
export const kindLabels = {
  get general() {
    return uiText("综合任务", "General task");
  },
  get development() {
    return uiText("开发任务", "Development task");
  },
  get presentation() {
    return uiText("演示文稿", "Presentation");
  },
};
export const complexityLabels = {
  get simple() {
    return uiText("简单", "Simple");
  },
  get standard() {
    return uiText("常规", "Standard");
  },
  get complex() {
    return uiText("复杂", "Complex");
  },
};
export function pipelineFor(view) {
  const tasks = (view.run?.tasks || []).filter((t) => t.status !== "superseded");
  return ["plan", "work", "coordinate", "review", "deliver"].map((phase) => {
    const items = tasks.filter((t) => t.phase === phase),
      completed = items.filter((t) => t.status === "completed").length;
    return {
      phase,
      label: {
        plan: uiText("规划选人", "Plan and select roles"),
        work: uiText("分工执行", "Assign and run"),
        coordinate: uiText("汇总整合", "Combine results"),
        review: uiText("独立复核", "Independent review"),
        deliver: uiText("总结交付", "Summarize and deliver"),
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
            title: uiText(
              "{0} 向 {1} 发起交流",
              "{0} started a conversation with {1}",
              m.name || uiText("用户", "User"),
              [...ids]
                .map((id) => data.roles.find((r) => r.id === id)?.name || uiText("成员", "Member"))
                .join("、"),
            ),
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
        : {
            ...m,
            text: uiText("此时输出尚未完成", "Output was still in progress at this point"),
            tools: [],
            finishedAt: undefined,
            status: "thinking",
          },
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
    detail: live?.detail || task?.title || uiText("随时准备加入协作", "Ready to join the team"),
    working: ["running", "thinking", "working", "connecting"].includes(state),
  };
}
