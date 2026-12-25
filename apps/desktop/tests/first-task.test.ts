import { expect, it } from "vitest";
import { completedFirstTask, firstTaskState } from "../src/lib/first-task-state";
import type { Session } from "../src/lib/types";
import type { OnboardingProgress } from "../src/lib/onboarding";

const progress: OnboardingProgress = {
  version: 1,
  step: "task",
  startedAt: 10,
  sampleSessionId: "sample",
};
const session = {
  id: "sample",
  mode: "single",
  status: "completed",
  messages: [
    {
      role: "assistant",
      status: "completed",
      runId: "run",
      time: 12,
      blocks: [{ type: "text", text: "已完成 [文件](fake.md)" }],
    },
  ],
} as Session;

it("does not count a claimed file link as a verified sample", () => {
  expect(firstTaskState(progress, session)).toBe("verify");
  expect(
    firstTaskState({ ...progress, sampleCompletedAt: 13, samplePath: "real.md" }, session),
  ).toBe("complete");
});
it("keeps reservations and missing sessions from silently starting another task", () => {
  expect(firstTaskState(progress)).toBe("missing");
  expect(firstTaskState(progress, { ...session, status: "idle", messages: [] })).toBe(
    "unconfirmed",
  );
  expect(firstTaskState(progress, { ...session, status: "thinking" })).toBe("running");
  expect(firstTaskState(progress, { ...session, status: "approval" })).toBe("approval");
  expect(firstTaskState(progress, { ...session, status: "cancelled" })).toBe("failed");
});
it("counts successful ordinary work without requiring an artifact", () => {
  expect(completedFirstTask(session, 10)?.runId).toBe("run");
  expect(completedFirstTask(session, 13)).toBeUndefined();
  expect(completedFirstTask({ ...session, status: "thinking" }, 10)).toBeUndefined();
  expect(
    completedFirstTask(
      { ...session, messages: [{ ...session.messages[0], segmentClosed: true }] },
      10,
    ),
  ).toBeUndefined();
  expect(completedFirstTask({ ...session, kind: "lumo" }, 10)).toBeUndefined();
  expect(completedFirstTask({ ...session, scheduleId: "schedule" }, 10)).toBeUndefined();
});
it("keeps the example bound to its own run when the user continues the same conversation", () => {
  const continued = {
    ...session,
    status: "thinking",
    messages: [
      ...session.messages,
      { ...session.messages[0], runId: "later", status: "thinking", time: 20 },
    ],
  } as Session;
  expect(firstTaskState({ ...progress, sampleRunId: "run" }, continued)).toBe("verify");
  expect(completedFirstTask(continued, 10, "later")).toBeUndefined();
  expect(completedFirstTask(continued, 10, "run")?.runId).toBe("run");
});

it.each(["error", "cancelled"] as const)(
  "keeps a %s sample retryable after later work succeeds or runs",
  (status) => {
    for (const later of ["completed", "thinking", "approval"] as const) {
      const continued = {
        ...session,
        status: later,
        messages: [
          { ...session.messages[0], status },
          { ...session.messages[0], runId: "later", status: later, time: 20 },
        ],
      } as Session;
      expect(firstTaskState({ ...progress, sampleRunId: "run" }, continued)).toBe("failed");
    }
  },
);

it("does not use another run when the bound run is absent", () => {
  expect(firstTaskState({ ...progress, sampleRunId: "missing" }, session)).toBe("unconfirmed");
});
