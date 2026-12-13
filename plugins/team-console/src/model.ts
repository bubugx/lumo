import { timingFor, pipelineSummary } from "@lumo/team-view/pipeline";
export function consoleView(snapshot, clock = Date.now()) {
  const tasks = snapshot?.run?.tasks || [],
    messages = snapshot?.messages || [],
    latest = new Map<any, any>();
  for (const m of messages) if (m.taskId) latest.set(m.taskId, m);
  const times = timingFor(snapshot || {}, clock),
    summary = pipelineSummary(snapshot || {}, times, clock);
  const alerts = tasks.flatMap((t) => {
    const m = latest.get(t.id),
      health = m?.health;
    if (t.status === "error")
      return [
        {
          task: t,
          message: m,
          label: "执行失败",
          detail: (m?.text?.trim() || snapshot.run.detail || "执行失败，查看会话记录后继续").slice(
            -900,
          ),
        },
      ];
    if (
      t.status === "running" &&
      ["retrying", "model_wait", "tool_wait", "checkpoint"].includes(health?.state)
    )
      return [
        {
          task: t,
          message: m,
          label: {
            retrying: "模型连接故障",
            model_wait: "等待模型",
            tool_wait: "工具等待",
            checkpoint: "阶段交接",
          }[health.state],
          detail: health.detail,
        },
      ];
    return [];
  });
  const requirements = snapshot?.run?.requirements || [];
  const checks = snapshot?.run?.review?.checks || [];
  return { tasks, messages, latest, times, summary, alerts, requirements, checks };
}
