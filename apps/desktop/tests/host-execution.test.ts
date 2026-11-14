import { expect, it } from "vitest";
import { projectExecution } from "../src/lib/host-execution";
import { createHostStream, type StoredHostEvent } from "../src/lib/host-stream";
import type { Session, TaskExecution } from "../src/lib/types";
const execution: TaskExecution = {
  id: "goal",
  kind: "goal",
  objective: "test",
  status: "active",
  createdAt: 1,
  elapsedMs: 0,
  iterations: 0,
  hostManaged: true,
};
const initial: Session = {
  id: "s",
  name: "test",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  messages: [],
  nativeIds: {},
  status: "idle",
  created: 1,
};
const record = (
  sequence: number,
  kind: string,
  data: Record<string, unknown>,
): StoredHostEvent => ({
  sequence,
  commandId: "goal",
  sessionId: "s",
  kind,
  data,
  at: sequence,
});
it("replays native continuations without preexisting placeholders and merges live duplicates once", async () => {
  const message = {
    id: "reply",
    role: "assistant",
    name: "agent",
    runId: "run",
    blocks: [],
    time: 1,
    status: "thinking",
  };
  const records = [
    record(1, "execution.state", { id: "goal", execution, status: "thinking" }),
    record(2, "execution.turn", { message }),
    record(3, "execution.files", {
      runId: "run",
      files: [{ path: "demo.ts", additions: 2, deletions: 1 }],
    }),
  ];
  let cursor = 0,
    sessions = [initial];
  const stream = createHostStream({
    cursor: () => cursor,
    replay: async (c) => ({
      events: records.filter((e) => e.sequence > c),
      nextCursor: 3,
      hasMore: false,
      snapshotRequired: false,
    }),
    apply: (e) => {
      sessions = projectExecution(sessions, e);
      cursor = e.sequence;
    },
    error: (e) => {
      throw e;
    },
  });
  stream.receiveRecord(records[2]);
  await stream.sync();
  stream.receiveRecord(records[1]);
  expect(sessions[0].execution?.hostManaged).toBe(true);
  expect(sessions[0].messages).toHaveLength(1);
  expect(sessions[0].messages[0].fileChanges?.[0].path).toBe("demo.ts");
  stream.stop();
});
it("does not let historical completed workflows overwrite a new task or a normal active run", () => {
  const event = record(1, "execution.state", {
    id: "old",
    execution: null,
    status: "completed",
  });
  const session = { ...initial, status: "thinking" as const, execution };
  expect(projectExecution([session], event)[0]).toBe(session);
  const normal = { ...initial, status: "thinking" as const };
  expect(projectExecution([normal], event)[0]).toBe(normal);
  expect(
    projectExecution(
      [session],
      record(2, "execution.state", {
        id: "goal",
        execution: null,
        status: "completed",
      }),
    )[0].execution,
  ).toBeUndefined();
});
it("projects guidance once and attaches changes only to the latest live segment", () => {
  const first = {
    id: "a",
    role: "assistant" as const,
    name: "agent",
    runId: "run",
    blocks: [],
    time: 1,
    segmentClosed: true,
  };
  const second = { ...first, id: "b", segmentClosed: false };
  const source = { ...initial, messages: [first, second] };
  const user = {
    id: "user",
    role: "user",
    blocks: [{ type: "text", text: "change" }],
  };
  const added = projectExecution(
    [source],
    record(1, "execution.guidance", { message: user }),
  );
  expect(
    projectExecution(
      added,
      record(2, "execution.guidance", { message: user }),
    )[0].messages,
  ).toHaveLength(3);
  const changed = projectExecution(
    added,
    record(3, "execution.files", { runId: "run", files: [{ path: "a" }] }),
  )[0];
  expect(changed.messages[0].fileChanges).toBeUndefined();
  expect(changed.messages[1].fileChanges).toEqual([{ path: "a" }]);
});
