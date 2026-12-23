import { activityLabel } from "@lumo/protocol/activity";
import { teamControlProgress, teamTasksConflict } from "./team";
import type { Message, Role, Session, TeamRun, TeamTask } from "./types";

export type TeamRoleActivity = {
  roleId: string;
  name: string;
  avatar?: string;
  agentId?: string;
  state:
    | "idle"
    | "waiting"
    | "connecting"
    | "thinking"
    | "working"
    | "approval"
    | "completed"
    | "error"
    | "paused";
  label: string;
  detail: string;
  taskId?: string;
  messageId?: string;
  completed: number;
  total: number;
};
export const teamTaskStates: Record<TeamTask["status"], string> = {
  pending: "待执行",
  running: "执行中",
  completed: "已完成",
  cancelled: "已暂停",
  error: "执行失败",
  superseded: "已调整",
};
export function taskWaitReason(task: TeamTask, run: TeamRun): string {
  if (task.status !== "pending") return "";
  if (run.status === "waiting") return task.waitingReason || run.detail || "等待补充要求";
  if (run.status !== "active") return "团队已暂停";
  if (task.waitingReason) return task.waitingReason;
  const pending = task.dependsOn.filter(
    (id) => run.tasks.find((t) => t.id === id)?.status !== "completed",
  );
  if (pending.length)
    return `等待前置：${pending
      .slice(0, 3)
      .map((id) => run.tasks.find((t) => t.id === id)?.title || id)
      .join("、")}`;
  if (run.tasks.some((t) => t.roleId === task.roleId && t.status === "running"))
    return "等待该成员当前任务结束";
  const running = run.tasks.filter((t) => t.status === "running");
  if (!run.hostManaged) {
    const blocked = running.find((other) => teamTasksConflict(task, other));
    if (blocked) return `等待文件范围释放：${blocked.title}`;
  }
  if (run.concurrency?.mode === "custom" && running.length >= run.concurrency.limit)
    return "已达本轮并发上限，等待空闲名额";
  return "等待调度";
}

export function taskWaitTargets(
  task: TeamTask,
  session: Session,
): {
  label: string;
  taskId?: string;
  messageId?: string;
}[] {
  const run = session.teamRun;
  if (!run) return [];
  const messages = (target: TeamTask) =>
    session.messages.filter((m) => m.teamRunId === run.id && m.teamTaskId === target.id);
  const own = messages(task)
    .slice()
    .reverse()
    .find((m) => m.approval);
  if (own) return [{ label: `处理审批：${own.approval!.title}`, messageId: own.id }];
  if (task.status !== "pending") return [];
  if (run.status !== "active")
    return [
      {
        label:
          run.status === "waiting"
            ? "查看原始要求并在会话中补充信息"
            : "查看团队暂停原因，确认后使用顶部继续按钮",
        messageId: session.messages.some((m) => m.id === run.userMessageId)
          ? run.userMessageId
          : undefined,
      },
    ];
  const dependencies = task.dependsOn.filter(
    (id) => run.tasks.find((t) => t.id === id)?.status !== "completed",
  );
  if (dependencies.length)
    return dependencies.map((id) => {
      const target = run.tasks.find((t) => t.id === id);
      return {
        label: target ? `查看前置任务：${target.title}` : `前置记录缺失：${id}，请联系协调者补齐`,
        taskId: target?.id,
      };
    });
  const occupied = run.tasks.find((t) => t.roleId === task.roleId && t.status === "running");
  if (occupied) {
    const approval = messages(occupied)
      .slice()
      .reverse()
      .find((m) => m.approval);
    return [
      {
        label: approval
          ? `处理成员当前审批：${approval.approval!.title}`
          : `查看成员当前任务：${occupied.title}`,
        taskId: occupied.id,
        messageId: approval?.id,
      },
    ];
  }
  return [
    {
      label: task.waitingReason
        ? "查看原始要求与等待原因；如需调整文件范围或分工，请在会话中告知协调者"
        : "等待团队调度，可查看原始要求",
      messageId: session.messages.some((m) => m.id === run.userMessageId)
        ? run.userMessageId
        : undefined,
    },
  ];
}

/** Build indexes once per snapshot; never scan an entire transcript per role. */
export function teamActivities(
  session: Session,
  roles: Role[],
  now = Date.now(),
): TeamRoleActivity[] {
  const run = session.teamRun;
  if (!run) return [];
  const tasks = new Map<string, TeamTask[]>();
  const messages = new Map<string, Message>();
  for (const task of run.tasks) {
    if (task.status === "superseded") continue;
    const list = tasks.get(task.roleId) || [];
    list.push(task);
    tasks.set(task.roleId, list);
  }
  for (const message of session.messages) {
    if (message.teamRunId === run.id && message.teamTaskId)
      messages.set(message.teamTaskId, message);
  }
  const members = new Map(roles.map((role) => [role.id, role]));
  const ids = new Set([
    ...(run.selectionMode === "auto" ? [] : session.roleIds),
    run.coordinatorId,
    ...tasks.keys(),
  ]);
  return [...ids].map((roleId) => {
    const role = members.get(roleId),
      list = tasks.get(roleId) || [];
    const task =
      list.find((t) => t.status === "running") ||
      list.find((t) => t.status === "error") ||
      list.find((t) => t.status === "pending") ||
      list.at(-1);
    const message = task
      ? messages.get(task.id) || session.messages.find((m) => m.id === task.messageId)
      : undefined;
    const base = {
      roleId,
      name: role?.name || "成员",
      avatar: role?.avatar,
      agentId: role?.agentId,
      taskId: task?.id,
      messageId: message?.id || task?.messageId,
      completed: list.filter((t) => t.status === "completed").length,
      total: list.length,
    };
    const activity = (
      state: TeamRoleActivity["state"],
      label: string,
      detail = task?.title || "",
    ) => ({ ...base, state, label, detail });
    if (!task)
      return run.status === "active" &&
        run.tasks.some((t) => t.phase === "plan" && ["pending", "running"].includes(t.status))
        ? activity("waiting", "等待分工", "负责人正在整理需求与分工")
        : activity("idle", "待命", "暂无分配任务");
    if (task.status === "error") return activity("error", "执行失败");
    if (task.status === "cancelled") return activity("paused", "已暂停");
    if (task.status === "completed") return activity("completed", "已完成");
    if (task.status === "pending") return activity("waiting", "等待中", taskWaitReason(task, run));
    if (message?.approval || message?.status === "approval")
      return activity("approval", "等待审批", message.approval?.title || task.title);
    // Cancellation is asynchronous. Keep the actual process status visible
    // while a paused team's members are still draining.
    if (run.status !== "active") return activity("paused", "正在停止");
    const health = message?.agentHealth;
    const blocks = message?.blocks || [];
    const tool = [...blocks]
      .reverse()
      .find(
        (b) =>
          b.type === "tool" &&
          ![
            "completed",
            "complete",
            "succeeded",
            "success",
            "done",
            "error",
            "failed",
            "cancelled",
          ].includes(b.status || ""),
      );
    if (tool) {
      if (health?.state === "tool_wait") return activity("working", "等待工具返回", health.detail);
      const { label, detail } = activityLabel(tool);
      return activity("working", label, detail || tool.title || task.title);
    }
    if (health && ["retrying", "model_wait", "compacting", "checkpoint"].includes(health.state))
      return activity(
        "thinking",
        (
          {
            retrying: "模型连接重试中",
            model_wait: "等待模型响应",
            compacting: "正在整理上下文",
            checkpoint: "正在阶段交接",
          } as Record<string, string>
        )[health.state],
        health.detail,
      );
    if (task.phase === "plan" && run.detail?.includes("自动修正团队流程"))
      return activity("thinking", "正在修正规划", run.detail);
    const control = teamControlProgress(
      blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n"),
    );
    if (control) {
      const stale =
        message?.agentLastOutputAt !== undefined && now - message.agentLastOutputAt >= 10000;
      return activity(
        stale ? "thinking" : "working",
        task.phase === "plan" ? "正在生成可执行分工" : "正在整理交接安排",
        `${control.tasks} 项分工 · ${control.requirements} 项验收要求已输出；${stale ? "等待 Agent 继续输出或结束本轮" : "等待本轮结束后校验并调度"}`,
      );
    }
    const last = blocks.at(-1);
    if (last?.type === "thought") return activity("thinking", "正在思考");
    if (last?.type === "text" && last.text) {
      const stale =
        message?.agentLastOutputAt !== undefined && now - message.agentLastOutputAt >= 10000;
      if (stale)
        return activity(
          "thinking",
          task.phase === "plan" ? "正在规划" : "等待 Agent 后续进展",
          `${task.title}；上次输出已收到，尚未收到新的执行事件`,
        );
      return activity("working", "正在输出");
    }
    if (!message?.agentReadyAt && !blocks.some((b) => b.type !== "log"))
      return activity("connecting", "正在连接");
    return activity(
      "thinking",
      task.phase === "plan" ? "正在规划" : task.phase === "review" ? "正在复核" : "正在执行",
    );
  });
}
