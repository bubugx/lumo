import type { OnboardingProgress } from "./onboarding";
import type { Message, Session } from "./types";

export function completedFirstTask(
  session: Session,
  since: number,
  runId?: string,
): Message | undefined {
  if (
    session.mode !== "single" ||
    session.kind ||
    session.scheduleId ||
    session.deviceTask ||
    session.channelTask ||
    (!runId && session.status !== "completed")
  )
    return;
  return session.messages
    .filter(
      (message) =>
        message.role === "assistant" &&
        message.status === "completed" &&
        !message.segmentClosed &&
        !!message.runId &&
        (!runId || message.runId === runId) &&
        message.time >= since,
    )
    .at(-1);
}

export function firstTaskState(progress: OnboardingProgress, session?: Session) {
  if (!progress.sampleSessionId) return "idle";
  if (!session) return "missing";
  if (progress.sampleCompletedAt && progress.samplePath) return "complete";
  if (progress.sampleRunId) {
    if (completedFirstTask(session, progress.startedAt || 0, progress.sampleRunId)) return "verify";
    const messages = session.messages.filter((message) => message.role === "assistant");
    const bound = messages.findLast((message) => message.runId === progress.sampleRunId);
    if (bound?.status === "error" || bound?.status === "cancelled") return "failed";
    if (!bound || bound.runId !== messages.at(-1)?.runId) return "unconfirmed";
    if (session.status === "approval") return "approval";
    if (session.status === "thinking") return "running";
    return "unconfirmed";
  }
  if (session.status === "approval") return "approval";
  if (session.status === "thinking") return "running";
  if (session.status === "error" || session.status === "cancelled") return "failed";
  if (completedFirstTask(session, progress.startedAt || 0)) return "verify";
  return "unconfirmed";
}

export const FIRST_TASK_FILENAME = "Lumo-待办清单.md";
export const FIRST_TASK_PROMPT = `这是一次 Lumo 入门示例。请把下面三项安排整理成带标题的 Markdown 待办清单，写入一份名为「${FIRST_TASK_FILENAME}」的 UTF-8 文件。使用本轮指定的产物目录；没有指定时使用当前工作目录。最后返回该文件的可点击链接。

示例安排：整理本周资料；检查待处理事项；记录下一步计划。

只完成这次小任务。无需联网、安装依赖、读取其他项目或安排其他角色；完成文件后结束。`;
