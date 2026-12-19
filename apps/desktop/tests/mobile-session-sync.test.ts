import { describe, expect, it } from "vitest";
import {
  ScopedSessionReads,
  sessionSyncScope,
  sessionSyncRetryDelay,
  historyPageDisposition,
  approvalResponseIssue,
} from "../../mobile/session-sync";
import type { MobileSession } from "@lumo/protocol/remote-types";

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
  it("reloads an empty history page instead of claiming a sparse retained transcript is complete", () => {
    const retained = {
      id: "a",
      detailVersion: "host:4",
      messageTotal: 4,
      messages: [{ id: "first" }, { id: "third" }, { id: "last" }],
    } as MobileSession;
    const page = { ...retained, messages: [] };
    expect(historyPageDisposition(retained, "a", "host:4", page)).toBe("refresh");
    expect(retained.messages).toHaveLength(3);
  });
  it("checks the page's own revision as well as current view state, with legacy compatibility", () => {
    const session = { id: "a", detailVersion: "host:4", messages: [] } as unknown as MobileSession;
    const page = { ...session, messages: [{ id: "older" }] } as MobileSession;
    expect(historyPageDisposition(session, "a", "host:4", page)).toBe("append");
    expect(
      historyPageDisposition(session, "a", "host:4", { ...page, detailVersion: "host:5" }),
    ).toBe("retry");
    expect(
      historyPageDisposition({ ...session, detailVersion: "host:5" }, "a", "host:4", page),
    ).toBe("retry");
    expect(
      historyPageDisposition(session, "a", "host:4", { ...page, detailVersion: undefined }),
    ).toBe("append");
    expect(() =>
      historyPageDisposition(session, "a", "host:4", { ...page, id: "foreign" }),
    ).toThrow("历史消息无效");
  });
  it("keeps a definitive stale approval separate from an unconfirmed transport failure", () => {
    const rejected = approvalResponseIssue(Error("审批已过期"));
    expect(rejected.rejected).toBe(true);
    expect(rejected.message).toContain("未重复提交");
    expect(rejected.message).not.toContain("尚未确认");
    expect(approvalResponseIssue(Error("该审批正在处理，请核对最新状态。")).rejected).toBe(true);
    expect(approvalResponseIssue(Error("读取超时"))).toMatchObject({ rejected: false });
    expect(approvalResponseIssue(Error("读取超时")).message).toContain("结果尚未确认");
  });
});
