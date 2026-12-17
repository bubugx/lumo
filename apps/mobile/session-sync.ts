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
