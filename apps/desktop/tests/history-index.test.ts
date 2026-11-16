import { expect, test } from "vitest";
import { failedUserMessage, messageChangesReady } from "../src/lib/sessions";
import type { Message, Session } from "../src/lib/types";
const message = (
  id: string,
  role: Message["role"],
  status?: Message["status"],
  runId?: string,
): Message => ({ id, role, status, runId, time: 1, name: id, blocks: [] });
const session = (messages: Message[], status: Session["status"] = "idle") =>
  ({ messages, status }) as Session;
test("failed turns stay associated with their user across later turns and session errors", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", "error"),
    message("u2", "user"),
    message("a2", "assistant", "completed"),
  ];
  expect(failedUserMessage(session(messages), "u1")).toBe(true);
  expect(failedUserMessage(session(messages), "u2")).toBe(false);
  expect(failedUserMessage(session(messages, "error"), "u2")).toBe(true);
  expect(failedUserMessage(session(messages), "missing")).toBe(false);
  expect(failedUserMessage(session(messages), "a1")).toBe(false);
  const next = [
    ...messages.slice(0, 1),
    { ...messages[1], status: "completed" as const },
    ...messages.slice(2),
  ];
  expect(failedUserMessage(session(next), "u1")).toBe(false);
});
test("run readiness observes live segments, closed segments, and active team/execution", () => {
  const done = message("done", "assistant", "completed", "run");
  const live = message("live", "assistant", "thinking", "run");
  const messages = [done, live];
  expect(messageChangesReady(done, session(messages))).toBe(false);
  expect(
    messageChangesReady(
      done,
      session([done, { ...live, segmentClosed: true }]),
    ),
  ).toBe(true);
  expect(
    messageChangesReady(done, session([done, { ...live, runId: "another" }])),
  ).toBe(true);
  expect(
    messageChangesReady({ ...done, teamRunId: "team" }, {
      ...session([done]),
      teamRun: { id: "team", status: "active" },
    } as Session),
  ).toBe(false);
  expect(
    messageChangesReady({ ...done, executionId: "exec" }, {
      ...session([done]),
      execution: { id: "exec", status: "active" },
    } as Session),
  ).toBe(false);
});
test("history scans are shared by all rows and invalidated by a new immutable snapshot", () => {
  const items = Array.from({ length: 1000 }, (_, i) =>
    message(
      "m" + i,
      i % 2 ? "assistant" : "user",
      i % 2 ? "completed" : undefined,
      "r" + i,
    ),
  );
  let visits = 0;
  const messages = new Proxy(items, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) visits++;
      return Reflect.get(target, key, receiver);
    },
  });
  const state = session(messages);
  for (const item of items) {
    messageChangesReady(item, state);
    if (item.role === "user") failedUserMessage(state, item.id);
  }
  expect(visits).toBe(items.length);
  const next = session([
    ...items,
    message("live", "assistant", "thinking", "r1"),
  ]);
  expect(messageChangesReady(items[1], next)).toBe(false);
  expect(messageChangesReady(items[1], state)).toBe(true);
});

test("stopped turns remain editable without marking later successful turns as failed", () => {
  const messages=[message('u1','user'),message('a1','assistant','cancelled'),message('u2','user'),message('a2','assistant','completed')];
  expect(failedUserMessage(session(messages),'u1')).toBe(true);
  expect(failedUserMessage(session(messages),'u2')).toBe(false);
  expect(failedUserMessage(session([message('u3','user')],'cancelled'),'u3')).toBe(true);
});
