import { expect, test } from "vitest";
import {
  applyContextEvent,
  applyContextEvents,
  assertContextSnapshot,
  createContextSnapshot,
  initialContextProjection,
  type ContextRuntimeEvent,
} from "@lumo/protocol/context-sharing";

function snapshot() {
  return createContextSnapshot({
    taskId: "task-context-1",
    attemptId: "attempt-context-1",
    title: "跨设备校验",
    instruction: "在目标项目执行检查并回传结果",
    projectRefs: [{ logicalProjectId: "project", role: "primary" }],
    resourceRefs: [{ kind: "skill", id: "review", version: "2" }],
    history: { mode: "new_run_with_pack", sourceSessionId: "source-session" },
  });
}

function event(
  projection: ReturnType<typeof initialContextProjection>,
  seq: number,
  state: ContextRuntimeEvent["state"],
): ContextRuntimeEvent {
  return {
    eventId: "event-" + seq,
    streamId: projection.attemptId,
    taskId: projection.taskId,
    attemptId: projection.attemptId,
    seq,
    revision: projection.revision,
    kind: "task.state",
    state,
    at: seq,
  };
}

test("context snapshots are canonical, immutable by digest, and contain no local path fields", () => {
  const value = snapshot();
  expect(assertContextSnapshot(JSON.parse(JSON.stringify(value)))).toEqual(value);
  expect(JSON.stringify(value)).not.toContain("/Users/");
  expect(() =>
    assertContextSnapshot({ ...value, intent: { ...value.intent, instruction: "changed" } }),
  ).toThrow("摘要不匹配");
});

test("context event application is ordered, idempotent, and reports a gap", () => {
  const projection = initialContextProjection(snapshot());
  const first = applyContextEvent(projection, event(projection, 1, "accepted"));
  expect(first.kind).toBe("applied");
  if (first.kind !== "applied") return;
  expect(applyContextEvent(first.projection, event(projection, 1, "accepted")).kind).toBe(
    "duplicate",
  );
  expect(applyContextEvent(first.projection, event(projection, 3, "running"))).toMatchObject({
    kind: "gap",
    expectedSeq: 2,
    receivedSeq: 3,
  });
  const applied = applyContextEvents(first.projection, [
    event(projection, 2, "running"),
    event(projection, 3, "succeeded"),
  ]);
  expect(applied).toMatchObject({
    kind: "applied",
    projection: { state: "succeeded", eventSeq: 3 },
  });
  expect(() => applyContextEvent(applied.projection, event(projection, 4, "running"))).toThrow(
    "不能从 succeeded",
  );
});
