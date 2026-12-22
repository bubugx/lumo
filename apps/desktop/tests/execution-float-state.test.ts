import { beforeEach, describe, expect, it } from "vitest";
import { executionFloatVisible, useExecutionFloat } from "../src/lib/execution-float-state";

beforeEach(() => useExecutionFloat.setState({ compact: true, manualOpen: false }));

describe("responsive execution overview", () => {
  it("allows manually opening an empty overview in either layout", () => {
    for (const compact of [false, true]) {
      useExecutionFloat.getState().setCompact(compact);
      expect(executionFloatVisible(useExecutionFloat.getState(), true, false)).toBe(false);
      useExecutionFloat.setState({ manualOpen: true });
      expect(executionFloatVisible(useExecutionFloat.getState(), true, false)).toBe(true);
      useExecutionFloat.getState().reset();
      expect(executionFloatVisible(useExecutionFloat.getState(), true, false)).toBe(false);
    }
  });

  it("starts collapsed in compact layouts and allows explicit opening even if desktop preference is off", () => {
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(false);
    useExecutionFloat.setState({ manualOpen: true });
    expect(executionFloatVisible(useExecutionFloat.getState(), false)).toBe(true);
    useExecutionFloat.setState({ manualOpen: false });
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(false);
  });

  it("keeps manual opening across compact resizes but resets when entering another layout", () => {
    useExecutionFloat.setState({ manualOpen: true });
    useExecutionFloat.getState().setCompact(true);
    expect(useExecutionFloat.getState().manualOpen).toBe(true);
    useExecutionFloat.getState().setCompact(false);
    expect(executionFloatVisible(useExecutionFloat.getState(), false)).toBe(false);
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(true);
    useExecutionFloat.getState().setCompact(true);
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(false);
  });

  it("clears transient opening on session or page change", () => {
    useExecutionFloat.setState({ manualOpen: true });
    useExecutionFloat.getState().reset();
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(false);
  });

  it("automatically reopens when room returns, while an explicit close stays closed", () => {
    useExecutionFloat.getState().setCompact(false);
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(true);
    useExecutionFloat.getState().setCompact(true);
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(false);
    useExecutionFloat.getState().setCompact(false);
    expect(executionFloatVisible(useExecutionFloat.getState(), true)).toBe(true);
    for (const compact of [true, false, true, false]) {
      useExecutionFloat.getState().setCompact(compact);
      expect(executionFloatVisible(useExecutionFloat.getState(), false)).toBe(false);
    }
  });
});

import { executionStarted, messageChangesReady } from "../src/lib/sessions";
import type { Message, Session } from "../src/lib/types";
const assistant = (fields: Partial<Message> = {}): Message => ({
  id: "reply",
  role: "assistant",
  name: "Agent",
  time: 1,
  blocks: [],
  ...fields,
});
it("does not count drafts and source-only conversations as started executions", () => {
  expect(executionStarted()).toBe(false);
  expect(executionStarted({ messages: [] })).toBe(false);
  expect(
    executionStarted({
      messages: [
        {
          ...assistant(),
          role: "user",
          attachments: [{ id: "image", name: "a.png", path: "/a", size: 1, mime: "image/png" }],
        },
      ],
    }),
  ).toBe(false);
  expect(executionStarted({ messages: [assistant({ status: "thinking", runId: "run" })] })).toBe(
    true,
  );
  expect(executionStarted({ messages: [assistant({ status: "completed" })] })).toBe(true);
});
it("publishes final changes only after the owning run or goal/team completes, including guidance segments", () => {
  expect(messageChangesReady(assistant({ status: "thinking" }))).toBe(false);
  expect(messageChangesReady(assistant({ status: "completed" }))).toBe(true);
  const completed = assistant({ status: "completed", runId: "run", segmentClosed: true });
  expect(
    messageChangesReady(completed, {
      messages: [completed, assistant({ id: "next", runId: "run", status: "thinking" })],
    } as Session),
  ).toBe(false);
  expect(
    messageChangesReady(completed, {
      messages: [completed, assistant({ id: "next", runId: "other", status: "thinking" })],
    } as Session),
  ).toBe(true);
  expect(
    messageChangesReady(assistant({ status: "completed", teamRunId: "team" }), {
      teamRun: { id: "team", status: "active" },
    } as Session),
  ).toBe(false);
  expect(
    messageChangesReady(assistant({ status: "completed", executionId: "goal" }), {
      execution: { id: "goal", status: "active" },
    } as Session),
  ).toBe(false);
});
