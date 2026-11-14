import { expect, it } from "vitest";
import data from "../../../packages/protocol/fixtures/host-session-mutation-v1.json";
import { projectHostSessions } from "../src/lib/host-sessions";
import { createHostStream, type StoredHostEvent } from "../src/lib/host-stream";
import { validateHostSnapshot } from "../src/lib/host-recovery";
import type { Snapshot } from "../src/lib/types";

const fixture = () =>
  structuredClone(data) as unknown as {
    snapshot: Snapshot;
    event: StoredHostEvent;
    expected: Snapshot;
  };

it("matches the host projection, preserves source history and leaves navigation unchanged", () => {
  const { snapshot, event, expected } = fixture();
  const result = { ...snapshot, ...projectHostSessions(snapshot, event) };
  expect(result).toEqual(expected);
  expect(snapshot.sessions[0].nativeIds).toEqual({ codex: "old-native" });
  validateHostSnapshot(result);
});

it("replays through the real ordered stream after disconnect, once, with an atomic version/cursor", async () => {
  const { snapshot, event, expected } = fixture();
  let current = snapshot;
  let count = 0;
  const errors: unknown[] = [];
  const stream = createHostStream({
    cursor: () => current.hostEventCursor!,
    replay: async (cursor) => ({
      events: cursor < event.sequence ? [event] : [],
      nextCursor: Math.max(cursor, event.sequence),
      hasMore: false,
      snapshotRequired: false,
    }),
    apply: (record) => {
      current = { ...current, ...projectHostSessions(current, record) };
      count++;
    },
    error: (error) => errors.push(error),
  });
  await stream.sync();
  stream.receiveRecord(event);
  await stream.sync();
  expect(current).toEqual(expected);
  expect(count).toBe(1);
  expect(errors).toEqual([]);
  stream.stop();
});

it("does not recreate a deleted session or overwrite edits when an acknowledged mutation is replayed", () => {
  const { expected, event } = fixture();
  const edited = {
    ...expected,
    sessions: expected.sessions.filter((s) => s.id !== "restored"),
  };
  edited.sessions[0].name = "用户重命名";
  const result = projectHostSessions(edited, event);
  expect(result.sessions).toBe(edited.sessions);
  expect(result.hostSessionRevision).toBe(1);
  expect(result.sessions.map((s) => s.id)).toEqual(["source", "unrelated"]);
});

it("rejects missing mutations, malformed versions and identity collisions without changing input", () => {
  const { snapshot, event } = fixture();
  const before = structuredClone(snapshot);
  for (const revision of [
    0,
    -1,
    0.5,
    2,
    Number.MAX_SAFE_INTEGER + 1,
    "1",
    undefined,
  ])
    expect(() =>
      projectHostSessions(snapshot, {
        ...event,
        data: { ...event.data, revision },
      }),
    ).toThrow();
  for (const mutation of [
    null,
    {},
    { create: [], invalidateNative: [] },
    { create: [snapshot.sessions[0]], invalidateNative: [] },
    { create: [{ id: "bad", messages: null }], invalidateNative: [] },
    { create: [{ id: "界".repeat(100), messages: [] }], invalidateNative: [] },
    { create: [], invalidateNative: ["missing"] },
    { create: [], invalidateNative: ["source", "source"] },
  ])
    expect(() =>
      projectHostSessions(snapshot, {
        ...event,
        data: { revision: 1, mutation },
      }),
    ).toThrow();
  expect(snapshot).toEqual(before);
  for (const hostSessionRevision of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(() =>
      validateHostSnapshot({ ...snapshot, hostSessionRevision }),
    ).toThrow();
});
