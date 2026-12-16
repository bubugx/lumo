import { expect, test, vi } from "vitest";
import { composerToken, createComposerCatalogCache } from "../../../apps/mobile/composer-catalog";
import {
  isOnDesktop,
  outgoingByAnchor,
  shouldQueueOutgoing,
} from "../../../apps/mobile/outgoing-message";
import type { MobileSession } from "../../../apps/mobile/connection-types";

test("mobile tokens support IME triggers and cursor edits without treating URLs as commands", () => {
  expect(composerToken("请用 ＠测试", 6)).toMatchObject({ trigger: "@", query: "测试", start: 3 });
  expect(composerToken("／goal", 5)).toMatchObject({ trigger: "/", query: "goal", start: 0 });
  expect(composerToken("@skill 后面的任务", 4)).toMatchObject({ query: "ski", end: 4 });
  expect(composerToken("https://example.com/goal", 24)).toBeNull();
  expect(composerToken("a@example.com", 13)).toBeNull();
});

test("catalog prefetch coalesces requests, isolates projects/devices and keeps stale data on failure", async () => {
  let now = 0;
  const data = { mentions: [{ id: "resource:s", name: "skill" }], commands: [] };
  const request = vi.fn(async () => data);
  const cache = createComposerCatalogCache(request, () => now);
  const scope = { deviceId: "a", agentId: "codex", workspaceId: "project" };
  const first = cache.load(scope);
  expect(cache.load(scope)).toBe(first);
  await first;
  await cache.load({ ...scope, sessionId: "new-session" });
  expect(request).toHaveBeenCalledTimes(1);
  await cache.load({ ...scope, deviceId: "b" });
  await cache.load({ ...scope, workspaceId: "other" });
  expect(request).toHaveBeenCalledTimes(3);
  now = 60001;
  request.mockRejectedValueOnce(Error("offline"));
  await expect(cache.load(scope)).rejects.toThrow("offline");
  expect(cache.peek(scope)).toBe(data);
  await cache.load(scope);
  await cache.load(scope, true);
  expect(request).toHaveBeenCalledTimes(6);
  expect(request).toHaveBeenLastCalledWith(scope, true);
});

test("queued sends stay out of history until the authoritative queue or message arrives", () => {
  const session = {
    mode: "single",
    status: "thinking",
    busy: true,
    messages: [],
  } as unknown as MobileSession;
  const turn = {
    deviceId: "a",
    sessionId: "s",
    id: "pending",
    text: "next task",
    attachments: [],
    accepted: false,
    queued: shouldQueueOutgoing(session),
  };
  expect(turn.queued).toBe(true);
  expect(outgoingByAnchor([], [turn]).size).toBe(0);
  expect(isOnDesktop(turn, session)).toBe(false);
  expect(
    isOnDesktop(turn, { ...session, queuedMessages: [{ id: turn.id, text: turn.text }] }),
  ).toBe(true);
  expect(
    isOnDesktop(turn, {
      ...session,
      messages: [{ id: turn.id, text: turn.text, role: "user" }] as MobileSession["messages"],
    }),
  ).toBe(true);
  expect(shouldQueueOutgoing({ ...session, mode: "team" })).toBe(false);
  expect(
    shouldQueueOutgoing({
      ...session,
      execution: { status: "active" } as MobileSession["execution"],
    }),
  ).toBe(false);
  expect(shouldQueueOutgoing({ ...session, status: "idle", busy: false })).toBe(false);
  expect(shouldQueueOutgoing({ ...session, status: "idle", busy: false, queueCount: 1 })).toBe(
    true,
  );
});
