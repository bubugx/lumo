import { expect, test } from "vitest";
import { advanceLumoMotion, lumoMotionState, type LumoWork } from "@lumo/protocol/lumo";
import { petStatus } from "../src/lib/pet-status";
import { companionPose } from "../src/lib/companion-motion";
import type { Session } from "../src/lib/types";

const parent = { status: "completed" };
const job = (status: string, id = "work"): LumoWork => ({
  id,
  kind: "task",
  title: id,
  agentId: "codex",
  status,
  stage: status === "completed" ? "done" : undefined,
});
test("the mascot distinguishes arranging, project execution, queueing and user approval", () => {
  expect(lumoMotionState({ status: "thinking" }, [])).toBe("thinking");
  expect(lumoMotionState(parent, [job("running")])).toBe("running");
  expect(lumoMotionState(parent, [job("queued")])).toBe("queued");
  expect(lumoMotionState(parent, [job("running"), job("approval", "approval")])).toBe("approval");
  expect(lumoMotionState({ status: "completed", queuePaused: true, queueCount: 1 }, [])).toBe(
    "paused",
  );
  expect(lumoMotionState(parent, [job("stopping")])).toBe("stopping");
});
test("successful completion celebrates once, settles and does not replay on a historical view", () => {
  const initial = advanceLumoMotion(undefined, "computer/manager", parent, [job("completed")], 0);
  expect(initial.state).toBe("idle");
  const running = advanceLumoMotion(initial, initial.scope, parent, [job("running")], 10);
  const review = advanceLumoMotion(
    running,
    initial.scope,
    parent,
    [{ ...job("completed"), stage: "review" }],
    15,
  );
  expect(review.state).toBe("approval");
  const done = advanceLumoMotion(review, initial.scope, parent, [job("completed")], 20);
  expect(done.state).toBe("completed");
  expect(advanceLumoMotion(done, initial.scope, parent, [job("completed")], 100).until).toBe(
    done.until,
  );
  expect(advanceLumoMotion(done, initial.scope, parent, [job("completed")], 3000).state).toBe(
    "idle",
  );
});
test("failed or cancelled project work never triggers a success celebration after the summary", () => {
  for (const [status, result] of [
    ["failed", "error"],
    ["cancelled", "cancelled"],
  ]) {
    const running = advanceLumoMotion(undefined, "manager", parent, [job("running")], 0);
    const summary = advanceLumoMotion(
      running,
      "manager",
      { status: "thinking" },
      [job(status)],
      10,
    );
    expect(advanceLumoMotion(summary, "manager", parent, [job(status)], 20).state).toBe(result);
  }
});
test("new work interrupts the completion effect and computer switches cannot inherit it", () => {
  const running = advanceLumoMotion(undefined, "computer-a", parent, [job("running")], 0);
  const done = advanceLumoMotion(running, "computer-a", parent, [job("completed")], 10);
  expect(advanceLumoMotion(done, "computer-a", parent, [job("approval")], 11).state).toBe(
    "approval",
  );
  expect(advanceLumoMotion(done, "computer-b", parent, [], 11).state).toBe("idle");
});
test("a later successful cycle is not marked failed because of an earlier failed task", () => {
  const first = advanceLumoMotion(undefined, "manager", parent, [job("running")], 0);
  const failed = advanceLumoMotion(first, "manager", parent, [job("failed")], 10);
  const next = advanceLumoMotion(
    failed,
    "manager",
    parent,
    [job("failed"), job("running", "next")],
    4000,
  );
  expect(
    advanceLumoMotion(next, "manager", parent, [job("failed"), job("completed", "next")], 5000)
      .state,
  ).toBe("completed");
});
const session = (patch: Partial<Session>): Session => ({
  id: "manager",
  name: "Lumo",
  kind: "lumo",
  agentId: "codex",
  workspaceId: "",
  mode: "single",
  profileId: "",
  created: 1,
  status: "completed",
  nativeIds: {},
  messages: [],
  ...patch,
});
test("the desktop pet keeps queued and paused delegated sessions visible", () => {
  const queued = session({
    id: "child",
    queuedMessages: [{ id: "queued" } as Session["messages"][number]],
  });
  expect(petStatus([queued], "manager", 1000)).toMatchObject({
    status: "queued",
    animationStatus: "queued",
    count: 1,
    sessionId: "child",
  });
  expect(petStatus([{ ...queued, queuePaused: true }], "manager", 1000).animationStatus).toBe(
    "paused",
  );
});
test("old successful history does not hide a current error or celebrate forever", () => {
  const old = session({
    messages: [
      {
        role: "assistant",
        status: "completed",
        finishedAt: 1,
        time: 1,
        blocks: [],
      } as Session["messages"][number],
    ],
  });
  expect(petStatus([old], "manager", 10000).status).toBe("idle");
  const failed = session({
    id: "failed",
    status: "error",
    messages: [
      {
        role: "assistant",
        status: "error",
        finishedAt: 9999,
        time: 9999,
        blocks: [],
      } as Session["messages"][number],
    ],
  });
  expect(petStatus([old, failed], "failed", 10000).status).toBe("error");
});
test("the independent pet follows real concierge work before a child session exists", () => {
  let work = [job("queued")];
  const projection = { frames: new Map(), work: () => work };
  const manager = session({});
  const status = (time: number, parentStatus = manager.status) =>
    petStatus([{ ...manager, status: parentStatus }], manager.id, time, projection);
  expect(status(100).animationStatus).toBe("queued");
  work = [job("running")];
  expect(status(200).animationStatus).toBe("running");
  work = [job("failed")];
  expect(status(300, "thinking").animationStatus).toBe("thinking");
  expect(status(400).animationStatus).toBe("error");
  expect(status(4000).animationStatus).toBe("idle");
  work = [job("running", "next")];
  expect(status(4100).animationStatus).toBe("running");
  work = [job("completed", "next")];
  expect(status(4200).animationStatus).toBe("completed");
  expect(status(8000).animationStatus).toBe("idle");
});
test("reduced motion keeps every companion pose static across time", () => {
  for (const state of [
    "thinking",
    "running",
    "approval",
    "queued",
    "paused",
    "stopping",
    "completed",
    "error",
    "cancelled",
  ] as const)
    expect(companionPose(state, 0, true)).toEqual(companionPose(state, 37, true));
});
