import type { Message } from "./types";

export function agentFailureText(error: unknown): string {
  if (typeof error === "string") {
    try {
      return agentFailureText(JSON.parse(error));
    } catch {
      return error;
    }
  }
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    if (typeof value.message === "string") return value.message;
    if (value.error) return agentFailureText(value.error);
  }
  return error == null ? "" : JSON.stringify(error);
}

export function agentHealthLabel(message: Pick<Message, "agentHealth">): string | undefined {
  const state = message.agentHealth?.state;
  return state
    ? (
        {
          retrying: "模型连接重试中",
          model_wait: "等待模型响应",
          compacting: "正在整理上下文",
          checkpoint: "正在阶段交接",
          tool_wait: "等待工具返回",
          stopped_pending_record: "已停止，等待保存记录",
        } as Record<string, string>
      )[state]
    : undefined;
}
