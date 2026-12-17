import type { Session } from "./types";
import type { VoiceTarget } from "./voice-controller";

export type VoiceOutput = {
  target: VoiceTarget;
  status: string;
  text: string;
  pending: boolean;
};
export function projectVoiceOutput(
  session: Session | undefined,
  baseline: Set<string>,
  request: string,
): Omit<VoiceOutput, "target"> {
  if (!session || session.archivedAt)
    return {
      status: "会话已归档或移除",
      text: "可以在客户端中恢复或查看完整会话。",
      pending: false,
    };
  const queued = session.queuedMessages?.some((message) =>
    message.blocks.some((block) => block.type === "text" && block.text?.trim() === request.trim()),
  );
  if (queued)
    return {
      status: "消息已加入等待队列",
      text: "当前任务结束后会继续处理这条消息。",
      pending: true,
    };
  const messages = session.messages.filter((message) => !baseline.has(message.id));
  const user = messages.findIndex((message) => message.role === "user");
  const replies = messages.slice(user + 1).filter((message) => message.role === "assistant");
  const reply = replies.at(-1);
  const text = replies
    .flatMap((message) =>
      message.blocks.filter((block) => block.type === "text").map((block) => block.text || ""),
    )
    .join("\n")
    .slice(-2400);
  const tool = reply?.blocks.filter((block) => block.type === "tool").at(-1);
  const pending = ["thinking", "approval"].includes(session.status);
  const status =
    session.status === "approval"
      ? "需要在客户端确认权限"
      : session.status === "error"
        ? "执行遇到问题"
        : session.status === "thinking"
          ? "Agent 正在处理"
          : session.status === "cancelled"
            ? "任务已停止"
            : replies.length
              ? "Agent 已回复"
              : "消息已提交";
  return {
    status,
    pending,
    text: text || (tool ? "正在执行工具操作…" : pending ? "等待 Agent 输出…" : "等待会话更新…"),
  };
}
