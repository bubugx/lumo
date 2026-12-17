import { describe, expect, it } from "vitest";
import {
  ScopedSessionReads,
  sessionSyncScope,
  sessionSyncRetryDelay,
} from "../../mobile/session-sync";

const scope = (sessionId = "a", epoch = 1, deviceId = "computer") =>
  sessionSyncScope({ activeDeviceId: deviceId, connectionEpoch: epoch }, sessionId);
describe("mobile conversation asynchronous reads", () => {
  it("does not revive a previous loading/error state after leaving and returning to the same view", () => {
    const connection = { activeDeviceId: "computer", connectionEpoch: 1 };
    const oldLoadingScope = sessionSyncScope(connection, "a", 1);
    const returnedViewScope = sessionSyncScope(connection, "a", 3);
    expect(oldLoadingScope).not.toEqual(returnedViewScope);
  });
  it("coalesces the current read without blocking independent history and detail requests", () => {
    const reads = new ScopedSessionReads();
    reads.select(scope());
    expect(reads.begin("history", scope())).toBeDefined();
    expect(reads.begin("history", scope())).toBeUndefined();
    expect(reads.begin("view", scope())).toBeDefined();
  });
  it("ignores a failed history page after moving to another session", async () => {
    const reads = new ScopedSessionReads();
    reads.select(scope("a"));
    const old = reads.begin("history", scope("a"))!;
    let reject!: (error: Error) => void;
    const failures: string[] = [];
    const pending = new Promise((_, fail) => {
      reject = fail;
    }).catch((error) => {
      if (reads.owns(old, scope("b"))) failures.push(error.message);
    });
    reads.select(scope("b"));
    reject(Error("桌面连接已断开"));
    await pending;
    expect(failures).toEqual([]);
  });
  it("does not let an A → B → A result end the new A history request", () => {
    const reads = new ScopedSessionReads();
    reads.select(scope("a"));
    const old = reads.begin("history", scope("a"))!;
    reads.select(scope("b"));
    reads.select(scope("a"));
    const current = reads.begin("history", scope("a"))!;
    expect(reads.finish(old, scope("a"))).toBe(false);
    expect(reads.owns(current, scope("a"))).toBe(true);
  });
  it("isolates reconnection generations even before React has rendered the new state", () => {
    const reads = new ScopedSessionReads();
    reads.select(scope());
    const old = reads.begin("view", scope())!;
    expect(reads.owns(old, scope("a", 2))).toBe(false);
    reads.select(scope("a", 2));
    const current = reads.begin("view", scope("a", 2))!;
    expect(reads.finish(old, scope("a", 2))).toBe(false);
    expect(reads.owns(current, scope("a", 2))).toBe(true);
  });
  it("allows a cancelled view to be retried without accepting its late finally callback", () => {
    const reads = new ScopedSessionReads();
    reads.select(scope());
    const old = reads.begin("view", scope())!;
    expect(reads.finish(old, scope())).toBe(true);
    const current = reads.begin("view", scope())!;
    expect(reads.finish(old, scope())).toBe(false);
    expect(reads.owns(current, scope())).toBe(true);
  });
  it("distinguishes computers with identical session ids and caps recovery polling at 30 seconds", () => {
    expect(scope("a", 1, "one")).not.toEqual(scope("a", 1, "two"));
    expect([0, 1, 2, 3, 30].map(sessionSyncRetryDelay)).toEqual([1500, 5000, 15000, 30000, 30000]);
  });
});
