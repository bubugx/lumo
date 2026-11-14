import { expect, it } from "vitest";
import { migrateLegacyQueue } from "../src/lib/queue-migration";
import {
  hydrateQueue,
  projectQueue,
  type PreparedQueueTurn,
  type QueueEntry,
} from "../src/lib/host-queue";
import type { Message, Session } from "../src/lib/types";
const message = (id: string): Message => ({
  id,
  role: "user",
  name: "你",
  time: 123,
  blocks: [{ id: "body", type: "text", text: id }],
  mentionIds: ["directory:/project"],
  contextIds: ["rule"],
  attachments: [
    {
      id: "file",
      name: "photo.png",
      path: "/tmp/photo.png",
      mime: "image/png",
      size: 10,
    },
  ],
});
const initial = (): Session => ({
  id: "s",
  name: "会话",
  workspaceId: "w",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  messages: [],
  queuedMessages: [message("one"), message("two")],
  nativeIds: {},
  status: "idle",
  created: 1,
});
it("resumes a partially committed migration from native truth, retaining order and metadata and requiring confirmation", async () => {
  let session = initial();
  const native: QueueEntry[] = [];
  let schedules = 0;
  let fail = true;
  const migrate = () =>
    migrateLegacyQueue({
      session: () => session,
      refresh: async () => ({ cursor: 5, entries: native, sessions: [] }),
      hydrate: (snapshot) => {
        session = hydrateQueue([session], snapshot)[0];
      },
      prepare: async () => ({}) as PreparedQueueTurn,
      schedule: async (message, spec) => {
        schedules++;
        expect(spec.requireConfirmation).toBe(true);
        const entry: QueueEntry = {
          messageId: message.id,
          sessionId: "s",
          revision: 0,
          ordinal: native.length + 1,
          status: "queued",
          message,
          createdAt: 1,
          updatedAt: 1,
        };
        native.push(entry);
        // IPC reply lost after durable commit: no duplicate schedule on retry.
        if (fail) {
          fail = false;
          throw Error("reply lost");
        }
        return entry;
      },
      apply: (entry) => {
        session = projectQueue([session], {
          kind: "queue.enqueued",
          sessionId: "s",
          data: { entry },
        })[0];
      },
    });
  await expect(migrate()).rejects.toThrow("reply lost");
  expect(session.queuedMessages?.map((m) => m.id)).toEqual(["one", "two"]);
  await migrate();
  expect(schedules).toBe(2);
  expect(native.map((e) => e.messageId)).toEqual(["one", "two"]);
  expect(session.queuedMessages?.every((m) => m.hostQueued)).toBe(true);
  expect(native[0].message).toEqual(message("one"));
  expect(session.queuedMessages?.[0].time).toBe(123);
  await migrate();
  expect(schedules).toBe(2);
});
it("does not drop legacy messages when preparation is unavailable and excludes team scheduling", async () => {
  let session = initial(),
    calls = 0;
  const options = {
    session: () => session,
    refresh: async () => ({ cursor: 0, entries: [], sessions: [] }),
    hydrate: () => {},
    prepare: async () => {
      throw Error("agent unavailable");
    },
    schedule: async () => {
      calls++;
      throw Error("not expected");
    },
    apply: () => {},
  };
  await expect(migrateLegacyQueue(options)).rejects.toThrow(
    "agent unavailable",
  );
  expect(session.queuedMessages).toHaveLength(2);
  expect(calls).toBe(0);
  session = { ...session, mode: "team" };
  await migrateLegacyQueue(options);
  expect(calls).toBe(0);
});
