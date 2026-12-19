import type { TaskInboxItem } from "@lumo/protocol/task-inbox";

export type TaskLinkSession = {
  id: string;
  name: string;
  workspaceId: string;
  agentId: string;
  mode: string;
  status: string;
  created: number;
  activity?: number;
  busy?: boolean;
  archivedAt?: number;
  inboxId?: string;
};

export function taskLinkSessions(
  sessions: TaskLinkSession[],
  tasks: TaskInboxItem[],
  item: TaskInboxItem,
) {
  return sessions
    .filter((session) => session.mode === "single" && !session.archivedAt)
    .map((session) => {
      const owner = tasks.find(
        (task) =>
          task.id !== item.id && task.state !== "dismissed" && task.sessionId === session.id,
      );
      return {
        ...session,
        unavailable: owner
          ? `已关联任务「${owner.title}」`
          : session.inboxId && session.inboxId !== item.id
            ? "已用于其他任务"
            : item.projectRequired && !session.workspaceId
              ? "此任务需要已绑定项目的会话"
              : "",
      };
    })
    .sort(
      (a, b) =>
        Number(!!a.unavailable) - Number(!!b.unavailable) ||
        Number(b.workspaceId === item.workspaceId) - Number(a.workspaceId === item.workspaceId) ||
        (b.activity || b.created) - (a.activity || a.created),
    );
}
