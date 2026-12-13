import type { Session } from "./types";
import { visibleTeamText } from "./team";
export function teamSharedContext(session: Session) {
  const index = session.messages.findIndex((m) => m.id === session.teamRun?.userMessageId);
  const text = (m: Session["messages"][number]) =>
    visibleTeamText(
      m.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n"),
    );
  const objective =
    index >= 0 ? session.messages[index] : session.messages.filter((m) => m.role === "user").at(-1);
  return {
    objective: objective ? text(objective) : "",
    history: session.messages
      .slice(0, Math.max(0, index))
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => `${m.name || m.role} [${m.id}]：${text(m)}`)
      .join("\n\n"),
  };
}

/** Immutable team objective plus bounded history. Live member tool transcripts
 * are supplied by host handoffs, never baked into every member template. */
export function teamObjectiveContext(session: Session): string {
  const index = session.messages.findIndex((m) => m.id === session.teamRun?.userMessageId);
  const objective =
    index >= 0 ? session.messages[index] : session.messages.filter((m) => m.role === "user").at(-1);
  const text = (m: Session["messages"][number]) =>
    m.blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
  const history = session.messages
    .slice(0, Math.max(0, index))
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => `${m.role === "user" ? "用户" : "成员已公开结果"}：${visibleTeamText(text(m))}`)
    .join("\n\n")
    .slice(-12000);
  return [
    objective ? `## 原始目标（完整）\n${text(objective)}` : "",
    history ? `## 此前公开对话背景\n${history}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Compatibility scheduler: the same bounded, relevant handoff policy as the
 * native scheduler. Hidden reasoning and process logs stay in source records. */
export function teamTaskContext(session: Session, task: import("./types").TeamTask): string {
  const origin = session.messages.findIndex((m) => m.id === session.teamRun?.userMessageId);
  const since = session.messages.slice(Math.max(0, origin + 1));
  const priority = (m: Session["messages"][number]) =>
    m.teamTaskId && task.dependsOn.includes(m.teamTaskId) ? 0 : m.teamTaskId === task.id ? 1 : 2;
  const candidates = since
    .filter(
      (m) =>
        m.role === "assistant" &&
        (!m.teamRunId || m.teamRunId === session.teamRun?.id) &&
        (task.phase !== "work" || priority(m) < 2),
    )
    .sort((a, b) => priority(a) - priority(b) || b.time - a.time);
  const excerpt = (text: string, budget: number) =>
    text.length <= budget
      ? text
      : text.slice(0, Math.floor((budget * 2) / 3)) +
        "\n[交接节选；完整记录见原消息]\n" +
        text.slice(-Math.floor(budget / 3));
  let remaining = task.phase === "work" ? 12000 : 20000;
  const results: string[] = [];
  for (const message of candidates) {
    if (remaining <= 200) break;
    const publicText = visibleTeamText(
      message.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n"),
    );
    const paths = message.fileChanges?.map((file) => file.path).join("\n") || "";
    const record = `${message.name}: ${publicText}${paths ? "\n交付文件：\n" + paths : ""}\n[原消息 ${message.id}]`;
    const bounded = excerpt(record, Math.min(remaining - 50, priority(message) < 2 ? 6000 : 2400));
    results.push(bounded);
    remaining -= bounded.length;
  }
  const guidance = (origin >= 0 ? since : [])
    .filter((m) => m.role === "user")
    .map((m) =>
      m.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n"),
    )
    .filter((text) => text.trim());
  const latest = guidance.pop();
  const previous = guidance
    .map((text) => excerpt(text, Math.floor(8000 / guidance.length)))
    .join("\n\n");
  return [
    previous ? `## 此前用户补充\n${previous}` : "",
    latest ? `## 最新用户补充（完整）\n${latest}` : "",
    results.length ? `## 相关成员交接\n请核验与当前任务相关的结果。\n${results.join("\n\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
