import type { Session } from "./types";
import type { VoiceTarget } from "./voice-controller";

export type VoiceOutput = {
  target: VoiceTarget;
  status: string;
  text: string;
  pending: boolean;
  autoSubmit?: boolean;
};
export function projectVoiceOutput(
  session: Session | undefined,
  baseline: Set<string>,
  request: string,
  messageId?: string,
): Omit<VoiceOutput, "target"> {
  if (!session || session.archivedAt)
    return {
      status: "会话已归档或移除",
      text: "可以在客户端中恢复或查看完整会话。",
      pending: false,
    };
  const queued = session.queuedMessages?.some((message) =>
    messageId
      ? message.id === messageId
      : message.blocks.some(
          (block) => block.type === "text" && block.text?.trim() === request.trim(),
        ),
  );
  if (queued)
    return {
      status: "消息已加入等待队列",
      text: "当前任务结束后会继续处理这条消息。",
      pending: true,
    };
  const messages = session.messages.filter((message) => !baseline.has(message.id));
  const user = messages.findIndex(
    (message) => message.role === "user" && (!messageId || message.id === messageId),
  );
  if (messageId && user < 0)
    return { status: "消息已交给 Lumo 管家", text: "等待会话更新…", pending: true };
  if (messageId && messages[user]?.sendError)
    return { status: "执行遇到问题", text: messages[user].sendError, pending: false };
  const nextUser = messageId
    ? messages.findIndex((message, index) => index > user && message.role === "user")
    : -1;
  const replies = messages
    .slice(user + 1, nextUser < 0 ? undefined : nextUser)
    .filter((message) => message.role === "assistant");
  const reply = replies.at(-1);
  const text = replies
    .flatMap((message) =>
      message.blocks.filter((block) => block.type === "text").map((block) => block.text || ""),
    )
    .join("\n")
    .slice(-2400);
  const tool = reply?.blocks.filter((block) => block.type === "tool").at(-1);
  const activity = messageId ? reply?.status || (reply ? "completed" : "thinking") : session.status;
  const pending = ["thinking", "approval"].includes(activity);
  const status =
    activity === "approval"
      ? "需要在客户端确认权限"
      : activity === "error"
        ? "执行遇到问题"
        : activity === "thinking"
          ? messageId
            ? "Lumo 管家正在处理"
            : "Agent 正在处理"
          : activity === "cancelled"
            ? "任务已停止"
            : replies.length
              ? messageId
                ? "Lumo 管家已回复"
                : "Agent 已回复"
              : "消息已提交";
  return {
    status,
    pending,
    text: text || (tool ? "正在执行工具操作…" : pending ? "等待 Agent 输出…" : "等待会话更新…"),
  };
}
