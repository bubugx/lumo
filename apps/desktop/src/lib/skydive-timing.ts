import { diagnostic } from "./diagnostics";
import type { AgentEvent, Session } from "./types";

const turns = new Map<string, { start: number; stages: Set<string> }>();

export function startSkydiveTiming(messageId: string, start: number) {
  if (turns.size >= 64) turns.delete(turns.keys().next().value!);
  turns.set(messageId, { start, stages: new Set() });
}

export function skydiveStage(messageId: string, stage: string, event = "native_ok") {
  const turn = turns.get(messageId);
  if (turn && !turn.stages.has(stage)) {
    turn.stages.add(stage);
    diagnostic(event, `skydive_${stage}`, performance.now() - turn.start);
  }
}

export function finishSkydiveTiming(messageId: string) {
  turns.delete(messageId);
}

export function observeSkydiveAgent(session: Session, index: number, event: AgentEvent) {
  if (!turns.size) return;
  let user = index - 1;
  while (user >= 0 && session.messages[user].role !== "user") user--;
  const id = session.messages[user]?.id;
  if (!id || !turns.has(id)) return;
  if (event.kind === "connection")
    skydiveStage(id, event.data.reused ? "connection_reused" : "connection_cold");
  if (event.kind === "prewarmed") skydiveStage(id, "connection_prewarmed");
  if (["session", "commands"].includes(event.kind)) skydiveStage(id, "agent_ready");
  if (event.kind === "text" && String(event.data.text || "").trim()) skydiveStage(id, "first_text");
  if (event.kind === "tool" && event.data.type !== "reasoning") {
    skydiveStage(id, "first_tool");
    if (
      ["completed", "failed", "error", "cancelled"].includes(String(event.data.status)) ||
      event.data.type === "tool_result"
    )
      skydiveStage(id, "first_tool_result");
  }
  if (event.kind === "done") {
    skydiveStage(id, "turn_done", event.data.status === "completed" ? "native_ok" : "native_error");
    finishSkydiveTiming(id);
  }
}
