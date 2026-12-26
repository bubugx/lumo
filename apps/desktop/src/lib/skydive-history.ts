import {
  activityDetails,
  activityFailed,
  activityLabel,
  activityRunning,
  isToolActivity,
  type ToolBlock,
} from "@lumo/protocol/activity";
import type { Message, Session } from "./types";

export type SkydiveIssue = {
  title: string;
  detail?: string;
  permission?: "accessibility" | "screen";
};
type TurnStatus = { label: string; issue?: SkydiveIssue };

function toolIssue(detail?: string): SkydiveIssue {
  if (detail?.includes("macOS 尚未允许当前运行的应用使用辅助功能"))
    return { title: "需要辅助功能权限", detail, permission: "accessibility" };
  if (detail?.includes("macOS 尚未允许当前运行的应用使用屏幕录制"))
    return { title: "需要屏幕录制权限", detail, permission: "screen" };
  return { title: "工具执行遇到问题", detail };
}

function failedTool(block: ToolBlock) {
  const detail = activityDetails(block).findLast(
    ({ label }) => label === "错误" || label === "输出",
  )?.text;
  if (activityFailed(block)) return toolIssue(detail);
  // An open or batch can succeed while its requested observation fails.
  if (!detail || !/computer_(?:batch|open)$/.test(activityLabel(block).detail)) return;
  try {
    const result = JSON.parse(detail);
    const failure = result.ok === false ? result.error : result.observation?.error;
    if (typeof failure === "string") return toolIssue(failure);
  } catch {
    // The provider may return plain text instead of a batch receipt.
  }
}

export function skydiveTurnStatus(user: Message, replies: Message[], queued = false): TurnStatus {
  if (queued) return { label: "等待执行" };
  if (user.sendError)
    return { label: "提交失败", issue: { title: "提交失败", detail: user.sendError } };
  const reply = replies.at(-1);
  if (reply?.status === "cancelled") return { label: "已停止" };
  if (reply?.status === "approval") return { label: "等待你的输入" };
  let label = "正在执行";
  let issue: SkydiveIssue | undefined;
  for (let index = replies.length - 1; index >= 0; index--) {
    const tool = replies[index].blocks.findLast(
      (block) =>
        isToolActivity(block) &&
        !/^lumo_tools · tools_(?:search|load)$/.test(activityLabel(block).detail),
    );
    if (!tool) continue;
    issue = failedTool(tool);
    if (!issue) {
      label = activityRunning(tool) ? "工具执行中" : "已收到工具回执";
    }
    break;
  }
  if (issue?.permission) return { label: issue.title, issue };
  if (reply?.status === "error") {
    const detail = reply.blocks.findLast((block) => block.type === "text")?.text;
    const connectionFailed =
      reply.agentHealth?.state === "retrying" ||
      /无法连接模型供应商|模型服务连接失败/.test(detail || "");
    const title = connectionFailed ? "模型连接失败" : "执行失败";
    return { label: title, issue: { title, detail: detail || issue?.detail } };
  }
  if (reply?.agentHealth?.state === "retrying" && reply.status === "thinking")
    return { label: "模型连接重试中" };
  if (issue) return { label: issue.title, issue };
  if (reply && reply.status !== "thinking") return { label: "已完成" };
  return { label };
}

export function skydiveStatus(session: Session | undefined): TurnStatus {
  if (!session) return { label: "" };
  const last = session.messages.findLastIndex((message) => message.role === "user");
  if (
    session.queuedMessages?.length &&
    (last < 0 || !["thinking", "approval"].includes(session.status))
  )
    return { label: session.queuePaused ? "队列已暂停" : "等待执行" };
  if (last < 0) return { label: "" };
  return skydiveTurnStatus(
    session.messages[last],
    session.messages.slice(last + 1).filter((message) => message.role === "assistant"),
  );
}
