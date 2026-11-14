import { describe, expect, it } from "vitest";
import {
  hydrateQueue,
  projectQueue,
  type QueueEntry,
} from "../src/lib/host-queue";
import type { Session } from "../src/lib/types";
const session: Session = {
  id: "s",
  name: "会话",
  workspaceId: "w",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  messages: [],
  nativeIds: {},
  status: "idle",
  created: 1,
};
const entry = (
  revision = 0,
  status = "queued",
  id = "u",
  ordinal = 1,
): QueueEntry => ({
  messageId: id,
  sessionId: "s",
  revision,
  status,
  ordinal,
  message: {
    id,
    role: "user",
    name: "你",
    time: 1,
    blocks: [{ id: "text", type: "text", text: "任务" }],
    contextIds: ["rule"],
    mentionIds: ["directory:/project"],
  },
  createdAt: 1,
  updatedAt: revision + 2,
});
const assistant = {
  id: "a",
  runId: "r",
  role: "assistant" as const,
  status: "thinking" as const,
  time: 2,
  name: "Agent",
  blocks: [],
};
const project = (
  s: Session,
  kind: string,
  revision: number,
  status: string,
  sequence: number,
  data = {},
) =>
  projectQueue([s], {
    kind,
    sessionId: "s",
    sequence,
    data: { entry: entry(revision, status), ...data },
  })[0];

describe("host queue projections", () => {
  it("keeps FIFO and complete message metadata despite out-of-order IPC acknowledgements", () => {
    let states = projectQueue([session], {
      kind: "queue.enqueued",
      sessionId: "s",
      data: { entry: entry(0, "queued", "second", 2) },
    });
    states = projectQueue(states, {
      kind: "queue.enqueued",
      sessionId: "s",
      data: { entry: entry() },
    });
    expect(states[0].queuedMessages?.map((m) => m.id)).toEqual(["u", "second"]);
    expect(states[0].queuedMessages?.[0].contextIds).toEqual(["rule"]);
    let s = project(states[0], "queue.turn", 1, "running", 5, {
      message: assistant,
    });
    s = project(s, "queue.enqueued", 0, "queued", 3);
    expect(s.queuedMessages?.map((m) => m.id)).toEqual(["second"]);
    expect(s.messages.map((m) => m.id)).toEqual(["u", "a"]);
    expect(
      project(s, "queue.turn", 1, "running", 5, { message: assistant })
        .messages,
    ).toHaveLength(2);
  });
  it("does not resurrect removed work from stale snapshots", () => {
    const removed = project(session, "queue.removed", 2, "removed", 10);
    const hydrated = hydrateQueue([removed], {
      cursor: 5,
      entries: [entry()],
      sessions: [],
    });
    expect(hydrated[0].queuedMessages).toEqual([]);
  });
  it("orders pause state and snapshot flags by the authoritative event cursor", () => {
    let s = project(session, "queue.paused", 0, "queued", 10, {
      reason: "失败暂停",
    });
    s = hydrateQueue([s], {
      cursor: 8,
      entries: [],
      sessions: [{ sessionId: "s", paused: false }],
    })[0];
    expect(s.queuePaused).toBe(true);
    expect(s.queueDetail).toBe("失败暂停");
    s = project(s, "queue.resumed", 1, "queued", 12);
    expect(s.queuePaused).toBe(false);
    // A resumed event also contains a new entry revision.
    expect(s.queuedMessages?.[0].queueRevision).toBe(1);
    s = hydrateQueue([s], {
      cursor: 11,
      entries: [],
      sessions: [{ sessionId: "s", paused: true, reason: "旧暂停" }],
    })[0];
    expect(s.queuePaused).toBe(false);
    s = hydrateQueue([s], {
      cursor: 15,
      entries: [],
      sessions: [{ sessionId: "s", paused: true, reason: "最新暂停" }],
    })[0];
    expect(s.queueDetail).toBe("最新暂停");
    s = hydrateQueue([s], { cursor: 16, entries: [], sessions: [] })[0];
    expect(s.queuePaused).toBe(false);
  });
  it("projects completion and changes onto the actual run without touching another active turn", () => {
    let s = project(session, "queue.turn", 1, "running", 2, {
      message: assistant,
    });
    s = {
      ...s,
      messages: [...s.messages, { ...assistant, id: "new", runId: "new-run" }],
    };
    s = projectQueue([s], {
      kind: "queue.files",
      sessionId: "s",
      sequence: 3,
      data: {
        runId: "r",
        files: [{ path: "test.ts", additions: 3, deletions: 1 }],
      },
    })[0];
    s = project(s, "queue.finished", 2, "error", 4, { runId: "r" });
    expect(s.messages[0].status).toBe("error");
    expect(s.messages[1].status).toBe("error");
    expect(s.messages[1].fileChanges?.[0].path).toBe("test.ts");
    expect(s.messages[2].status).toBe("thinking");
    expect(s.status).toBe("thinking");
    expect(s.queuedMessages).toEqual([]);
  });
  it("isolates session flags and rejects entries owned by another session", () => {
    const other = { ...entry(), sessionId: "other" };
    expect(
      projectQueue([session], {
        kind: "queue.enqueued",
        sessionId: "s",
        data: { entry: other },
      })[0],
    ).toBe(session);
    expect(
      projectQueue([session], {
        kind: "queue.paused",
        sessionId: "other",
        sequence: 1,
        data: {},
      })[0],
    ).toBe(session);
  });
});

it("retries a historical queued turn at its original position and preserves later messages", () => {
  const old = { ...assistant, id: "old-reply", status: "error" as const };
  const laterUser = { ...entry().message, id: "later-user" };
  const laterReply = {
    ...assistant,
    id: "later-reply",
    runId: "later",
    status: "completed" as const,
  };
  const initial = {
    ...session,
    messages: [
      { ...entry().message, status: "error" as const },
      old,
      laterUser,
      laterReply,
    ],
    queueVersions: { u: 2 },
  };
  const retried = project(initial, "queue.turn", 4, "running", 10, {
    message: { ...assistant, id: "retry-reply", runId: "retry" },
  });
  expect(retried.messages.map((m) => m.id)).toEqual([
    "u",
    "retry-reply",
    "later-user",
    "later-reply",
  ]);
  expect(retried.messages[0].status).toBeUndefined();
  expect(retried.messages[3]).toBe(laterReply);
});
