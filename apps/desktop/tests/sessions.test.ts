import { expect, it } from "vitest";
import { forkSessionSnapshot } from "../src/lib/sessions";
import type { Session } from "../src/lib/types";
it("fork snapshots detach live execution and approval state while preserving context and attachments", () => {
  const original = {
    id: "source",
    workspaceId: "work",
    name: "讨论",
    agentId: "codex",
    profileId: "custom",
    nativeModel: "gpt-fixture",
    mode: "team",
    roleIds: ["builder"],
    permissionMode: "ask",
    contextIds: ["resource"],
    status: "approval",
    nativeIds: { key: "native" },
    created: 1,
    pinnedAt: 2,
    archivedAt: 3,
    scheduleId: "schedule",
    execution: { status: "active" },
    teamRun: { status: "active" },
    messages: [
      {
        id: "message",
        role: "assistant",
        name: "Builder",
        time: 1,
        status: "approval",
        approval: { id: "approval" },
        runId: "run",
        nativeKey: "native-key",
        executionId: "execution",
        teamRunId: "team",
        blocks: [{ type: "text", text: "Working" }],
        attachments: [
          { id: "file", name: "notes.md", path: "/tmp/notes.md", mime: "text/markdown", size: 1 },
        ],
      },
    ],
  } as Session;
  const copy = forkSessionSnapshot(original);
  original.checkpointRestore = {
    restoreId: "restore",
    sessionId: "older-session",
    runId: "older-run",
  };
  expect(forkSessionSnapshot(original).checkpointRestore).toBeUndefined();
  expect(copy).toMatchObject({
    workspaceId: "work",
    agentId: "codex",
    profileId: "custom",
    nativeModel: "gpt-fixture",
    mode: "team",
    roleIds: ["builder"],
    permissionMode: "ask",
    contextIds: ["resource"],
    status: "idle",
    nativeIds: {},
  });
  expect(copy.execution).toBeUndefined();
  expect(copy.teamRun).toBeUndefined();
  expect(copy.scheduleId).toBeUndefined();
  expect(copy.messages[0]).toMatchObject({
    status: "cancelled",
    approval: undefined,
    runId: undefined,
    nativeKey: undefined,
  });
  copy.messages[0].blocks[0].text = "New content";
  expect(original.messages[0].blocks[0].text).toBe("Working");
  expect(copy.messages[0].attachments![0].path).toBe("/tmp/notes.md");
});

import { failedUserMessage } from "../src/lib/sessions";
import { replaceFailedTurn, insertTurnReply } from "../src/lib/sessions";
it("retries replace only the selected failed turn and insert its response before later user turns", () => {
  const messages = [
    { id: "u1", role: "user", time: 1, status: "error" },
    { id: "a1", role: "assistant", status: "error" },
    { id: "e1", role: "system" },
    { id: "u2", role: "user", time: 2 },
    { id: "a2", role: "assistant", status: "completed" },
  ] as Session["messages"];
  const replay = replaceFailedTurn(messages, { ...messages[0], status: undefined });
  expect(replay.map((m) => m.id)).toEqual(["u1", "u2", "a2"]);
  const inserted = insertTurnReply(replay, "u1", {
    id: "a-new",
    role: "assistant",
    name: "Agent",
    time: 3,
    blocks: [],
  });
  expect(inserted.map((m) => m.id)).toEqual(["u1", "a-new", "u2", "a2"]);
  expect(inserted[0].time).toBe(1);
  expect(inserted.at(-1)).toBe(messages.at(-1));
});
it("failed actions belong only to their user turn including send errors without an assistant", () => {
  const session = {
    status: "completed",
    messages: [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant", status: "error" },
      { id: "u2", role: "user" },
      { id: "a2", role: "assistant", status: "completed" },
    ],
  } as Session;
  expect(failedUserMessage(session, "u1")).toBe(true);
  expect(failedUserMessage(session, "u2")).toBe(false);
  expect(failedUserMessage(session, "a1")).toBe(false);
  expect(failedUserMessage({ ...session, status: "error" }, "u2")).toBe(true);
  expect(failedUserMessage({ ...session, status: "thinking" }, "u2")).toBe(false);
});

import { terminalContextRuns } from "../src/lib/sessions";
it("a completed guidance segment does not make an active CLI run part of the final prepared context", () => {
  const message = { id: "m", role: "assistant", name: "Agent", time: 1, blocks: [] } as const;
  const messages = [
    { ...message, id: "closed", runId: "live", status: "completed", segmentClosed: true },
    { ...message, id: "active", runId: "live", status: "thinking" },
    { ...message, id: "complete", runId: "done", status: "completed" },
    { ...message, id: "failed", runId: "failed", status: "error" },
    { ...message, id: "cancelled", runId: "cancelled", status: "cancelled" },
  ] as Session["messages"];
  expect(terminalContextRuns(messages)).toEqual(["done", "failed", "cancelled"]);
});
it("forks only the requested historical interval and never reuses native history", () => {
  const source = {
    id: "source",
    workspaceId: "work",
    name: "历史",
    agentId: "codex",
    profileId: "",
    mode: "single",
    roleIds: [],
    status: "idle",
    created: 1,
    nativeIds: { key: "old" },
    messages: ["early", "start", "end", "later"].map((id, i) => ({
      id,
      role: i % 2 ? "assistant" : "user",
      name: id,
      time: i,
      blocks: [{ id: id + "-text", type: "text", text: id }],
    })),
  } as Session;
  const fork = forkSessionSnapshot(source, { fromMessageId: "start", toMessageId: "end" });
  expect(fork.messages.map((m) => m.blocks[0].text)).toEqual(["start", "end"]);
  expect(fork.nativeIds).toEqual({});
  expect(source.messages).toHaveLength(4);
  expect(fork.messages[0].id).not.toBe("start");
});
