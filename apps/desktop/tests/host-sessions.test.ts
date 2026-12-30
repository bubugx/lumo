import { expect, it } from "vitest";
import data from "../../../packages/protocol/fixtures/host-session-mutation-v1.json";
import { projectHostSessions } from "../src/lib/host-sessions";
import { createHostStream, type StoredHostEvent } from "../src/lib/host-stream";
import { validateHostSnapshot } from "../src/lib/host-recovery";
import type { Snapshot, Session } from "../src/lib/types";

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

it("appends a proactive reply to its owning session exactly once", () => {
  const { snapshot, event } = fixture();
  const progress = {
    id: "lumo-progress-one",
    role: "assistant",
    name: "Lumo",
    time: event.at,
    blocks: [{ id: "update", type: "text", text: "检查结果已经就绪。" }],
    lumoProgress: true,
  };
  event.data.mutation = {
    create: [],
    invalidateNative: [],
    changes: [{ collection: "sessionMessages", id: "source", value: progress }],
  };
  const projected = projectHostSessions(snapshot, event);
  expect(projected.sessions[0].messages).toEqual([...snapshot.sessions[0].messages, progress]);
  expect(projected.sessions[1]).toBe(snapshot.sessions[1]);
  expect(projectHostSessions(projected, event).sessions).toBe(projected.sessions);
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
  for (const revision of [0, -1, 0.5, 2, Number.MAX_SAFE_INTEGER + 1, "1", undefined])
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
    expect(() => validateHostSnapshot({ ...snapshot, hostSessionRevision })).toThrow();
});

it("replays archival without deleting messages or creating a second session", () => {
  const session = { id: "s", messages: [{ id: "kept" }], nativeIds: {} } as unknown as Session;
  const initial = { sessions: [session], hostSessionRevision: 0 };
  const event = {
    sequence: 1,
    commandId: "archive",
    sessionId: "s",
    kind: "session.changed",
    at: 1,
    data: { revision: 1, mutation: { create: [], invalidateNative: [], archive: { s: 123 } } },
  };
  const projected = projectHostSessions(initial, event);
  expect(projected.sessions[0].archivedAt).toBe(123);
  expect(projected.sessions[0].messages).toEqual(session.messages);
  expect(projectHostSessions(projected, event).sessions).toBe(projected.sessions);
});

it("follows a relocated task directory once, preserves history and clears the old native thread", () => {
  const { snapshot, event } = fixture();
  snapshot.sessions[0].directory = "/removed-worktree";
  const location = {
    directory: "/project",
    projectDirectories: [{ id: "project", name: "项目", path: "/project" }],
  };
  const relocated = {
    ...event,
    data: {
      revision: 1,
      mutation: { create: [], invalidateNative: [], relocate: { source: location } },
    },
  };
  const projected = projectHostSessions(snapshot, relocated);
  expect(projected.sessions[0].directory).toBe("/project");
  expect(projected.sessions[0].projectDirectories).toEqual(location.projectDirectories);
  expect(projected.sessions[0].nativeIds).toEqual({});
  expect(projected.sessions[0].messages).toBe(snapshot.sessions[0].messages);
  expect(projected.sessions[1]).toBe(snapshot.sessions[1]);
  expect(projectHostSessions(projected, relocated).sessions).toBe(projected.sessions);
  expect(snapshot.sessions[0].directory).toBe("/removed-worktree");
});

it("rejects malformed directory relocations without modifying sessions", () => {
  const { snapshot, event } = fixture();
  const before = structuredClone(snapshot);
  for (const relocate of [
    [],
    { missing: { directory: "/project", projectDirectories: [] } },
    { source: { directory: "relative/path", projectDirectories: [] } },
    { source: { directory: "/project\u0000", projectDirectories: [] } },
    { source: { directory: "/project", projectDirectories: null } },
    { source: { directory: "/project", projectDirectories: [{ path: "relative" }] } },
  ])
    expect(() =>
      projectHostSessions(snapshot, {
        ...event,
        data: { revision: 1, mutation: { create: [], invalidateNative: [], relocate } },
      }),
    ).toThrow();
  expect(snapshot).toEqual(before);
});

it("replays project and role edits while preserving conversation content", () => {
  const { snapshot, event } = fixture();
  const session = snapshot.sessions[0];
  const revision = (snapshot.hostSessionRevision ?? 0) + 1;
  const changed = {
    ...event,
    data: {
      revision,
      mutation: {
        create: [],
        invalidateNative: [],
        changes: [
          {
            collection: "workspaces",
            id: "added",
            value: { id: "added", name: "项目", path: "/qa" },
          },
          { collection: "sessions", id: session.id, value: { name: "更名", renamed: true } },
        ],
      },
    },
  };
  const next = projectHostSessions(snapshot, changed);
  expect(next.sessions[0].name).toBe("更名");
  expect(next.sessions[0].messages).toBe(session.messages);
  expect(next.workspaces?.find(({ id }) => id === "added")?.name).toBe("项目");
  expect(projectHostSessions(next, changed).sessions).toBe(next.sessions);
});

it("projects host session settings without blocking the event cursor or replacing history", () => {
  const { snapshot, event } = fixture();
  const settings = {
    name: "执行会话",
    renamed: true,
    archivedAt: null,
    pinnedAt: 123,
    agentId: "cursor",
    profileId: "",
    nativeModel: "fixture-model",
    providerInstanceId: null,
    reasoningEffort: "high",
    permissionMode: "full",
    mode: "single",
    roleIds: [],
    execution: null,
  };
  event.data.mutation = {
    create: [],
    invalidateNative: ["source"],
    changes: [{ collection: "sessions", id: "source", value: settings }],
  };
  const projected = projectHostSessions(snapshot, event);
  expect(projected.sessions[0]).toMatchObject({
    ...settings,
    archivedAt: undefined,
    nativeIds: {},
  });
  expect(projected.sessions[0].messages).toBe(snapshot.sessions[0].messages);
  expect(projected.sessions[1]).toBe(snapshot.sessions[1]);
  expect(projected.hostEventCursor).toBe(event.sequence);
  expect(projected.hostSessionRevision).toBe(1);
  expect(projectHostSessions(projected, event).sessions).toBe(projected.sessions);

  for (const value of [{ messages: [] }, { id: "another" }, { nativeIds: {} }]) {
    event.data.mutation = {
      create: [],
      invalidateNative: [],
      changes: [{ collection: "sessions", id: "source", value }],
    };
    expect(() => projectHostSessions(snapshot, event)).toThrow("宿主会话元数据无效");
  }
});
