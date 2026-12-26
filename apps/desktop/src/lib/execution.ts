import type { Session, TaskExecution } from "./types";
export type ExecutionCommand = {
  kind: "goal" | "loop";
  objective: string;
  intervalMs?: number;
};
export function parseExecutionCommand(text: string): ExecutionCommand | null {
  const value = text.trim();
  const suffix = value.match(
    /^([\s\S]+?)(?<![a-z0-9_/.:-])\/(goal|loop)(?:\s+(\d+(?:\.\d+)?(?:s|m|h|秒|分钟|小时)))?$/i,
  );
  const match =
    value.match(/^\/(goal|loop)(?:\s+([\s\S]*))?$/i) ||
    (suffix ? [suffix[0], suffix[2], `${suffix[3] || ""} ${suffix[1]}`.trim()] : null);
  if (!match) return null;
  const kind = match[1].toLowerCase() as "goal" | "loop";
  let objective = match[2]?.trim() || "";
  let intervalMs: number | undefined;
  if (kind === "loop") {
    const interval = objective.match(/^(\d+(?:\.\d+)?)(s|m|h|秒|分钟|小时)\s+([\s\S]+)$/i);
    if (interval) {
      intervalMs =
        Number(interval[1]) *
        (/^(h|小时)$/i.test(interval[2])
          ? 3600000
          : /^(m|分钟)$/i.test(interval[2])
            ? 60000
            : 1000);
      objective = interval[3].trim();
      if (intervalMs < 10000 || intervalMs > 86400000)
        throw Error("循环间隔需在 10 秒至 24 小时之间");
    } else intervalMs = 300000;
  }
  if ([...objective].length > 100000) throw Error("目标内容不能超过 100000 字符");
  return { kind, objective, intervalMs };
}
export function executionElapsed(task: TaskExecution, now = Date.now()) {
  return (
    task.elapsedMs +
    (task.status === "active" && task.resumedAt ? Math.max(0, now - task.resumedAt) : 0)
  );
}
export function pausedExecution(
  task: TaskExecution,
  status: TaskExecution["status"] = "paused",
): TaskExecution {
  return {
    ...task,
    status,
    elapsedMs: executionElapsed(task),
    resumedAt: undefined,
    nextRun: undefined,
  };
}
export function executionInstructions(task: TaskExecution) {
  if (task.kind === "loop")
    return "每次只执行一次检查或操作并报告实际结果；不要在 CLI 内再次创建计时器或循环。";
  return "当前处于持续目标模式。按用户的目标和验收要求推进实现和验证，不能只给计划。目标已实现且所需验证通过时，在回复最后单独输出 <lumo-goal>complete</lumo-goal>。还有可执行工作时输出 <lumo-goal>continue</lumo-goal>。只有缺少达成目标必需的信息或外部条件且无法自行补齐时，才在最后输出 <lumo-goal>blocked</lumo-goal>，并在标记前一行用“阻塞原因：”说明具体缺什么。补充验证的限制可以在结果中注明。";
}
export function executionPrompt(task: TaskExecution) {
  if (task.kind === "loop")
    return `这是循环任务的第 ${task.iterations + 1} 次执行。任务：${task.objective}`;
  return `目标：${task.objective}${task.iterations ? "\n以上一轮实际结果为基础继续推进。" : ""}`;
}
export function goalOutcome(text: string): "complete" | "blocked" | "continue" | null {
  return (
    (text.match(/(?:^|\n)\s*<lumo-goal>(complete|blocked|continue)<\/lumo-goal>\s*$/)?.[1] as
      "complete" | "blocked" | "continue" | undefined) || null
  );
}

export function goalBlocker(text: string) {
  const reason = text
    .match(
      /(?:^|\n)[ \t]*(?:阻塞原因[：:]|Blocker:)([^\r\n]+)\r?\n\s*<lumo-goal>blocked<\/lumo-goal>\s*$/,
    )?.[1]
    ?.trim();
  if (reason) return Array.from(reason).slice(0, 240).join("");
}

export function reconcileCompletedExecution(session: Session): Session {
  const task = session.execution;
  if (task?.kind !== "goal" || task.status !== "error") return session;
  const completed = session.messages.some(
    (message) =>
      message.role === "assistant" &&
      message.executionId === task.id &&
      message.status === "completed" &&
      goalOutcome(
        message.blocks
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n"),
      ) === "complete",
  );
  return completed
    ? {
        ...session,
        execution: undefined,
        status: session.status === "error" ? "completed" : session.status,
      }
    : session;
}

export function executionMessage(text: string) {
  try {
    return parseExecutionCommand(text);
  } catch {
    return null;
  }
}
