import { localize } from "./mobile-copy";
import type { MobileSession } from "@lumo/protocol/remote-types";

type ConnectionScope = { activeDeviceId?: string; connectionEpoch?: number };
export const sessionSyncScope = (state: ConnectionScope, sessionId: string, viewGeneration = 0) =>
  JSON.stringify([
    state.activeDeviceId || "",
    sessionId,
    state.connectionEpoch || 0,
    viewGeneration,
  ]);

type ReadToken = { scope: string; generation: number; kind: string };

/** Reads belong to one view and connection lifetime, including A → B → A navigation. */
export class ScopedSessionReads {
  private scope = "";
  private generation = 0;
  private pending = new Map<string, ReadToken>();
  select(scope: string) {
    if (scope === this.scope) return;
    this.scope = scope;
    this.generation++;
    this.pending.clear();
  }
  begin(kind: string, scope: string) {
    if (scope !== this.scope || this.pending.has(kind)) return;
    const token = { scope, generation: this.generation, kind };
    this.pending.set(kind, token);
    return token;
  }
  owns(token: ReadToken, liveScope: string) {
    return (
      liveScope === token.scope &&
      this.scope === token.scope &&
      this.generation === token.generation &&
      this.pending.get(token.kind) === token
    );
  }
  finish(token: ReadToken, liveScope: string) {
    if (!this.owns(token, liveScope)) return false;
    this.pending.delete(token.kind);
    return true;
  }
}

export type SessionSyncIssue = { scope: string; message: string; recoverable: boolean };
export const sessionSyncRetryDelay = (attempt: number) =>
  [1500, 5000, 15000, 30000][Math.min(Math.max(0, attempt), 3)];

export function historyPageDisposition(
  current: MobileSession | undefined,
  sessionId: string,
  version: string | undefined,
  page: MobileSession,
) {
  if (page?.id !== sessionId || !Array.isArray(page.messages))
    throw Error(
      localize(
        "电脑返回的历史消息无效，请重新同步会话。",
        "The computer returned invalid message history. Resync the conversation.",
      ),
    );
  if (
    current?.id !== sessionId ||
    current.detailVersion !== version ||
    (page.detailVersion !== undefined && page.detailVersion !== version)
  )
    return "retry";
  // The cursor can already be at the first source message while an earlier
  // insertion left a gap in retained history. Reload instead of declaring EOF.
  return page.messages.length ? "append" : "refresh";
}

export function approvalResponseIssue(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const rejected = [
    "审批已过期",
    "该审批正在处理，请核对最新状态。",
    "Approval expired",
    "This approval is being processed. Check its latest status.",
  ].includes(message);
  return {
    rejected,
    message: rejected
      ? localize(
          "这条审批的状态已变化，未重复提交；正在同步最新状态。",
          "This approval has changed. Your response was not sent again. Syncing the latest status.",
        )
      : localize(
          "审批结果尚未确认，请连接恢复后核对审批状态，再手动重试。{1}",
          "The approval result is unconfirmed. Reconnect and check its status before trying again. {1}",
          message,
        ),
  };
}
