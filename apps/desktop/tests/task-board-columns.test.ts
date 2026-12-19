import { expect, test } from "vitest";
import {
  inboxStages,
  moveTaskBoardStage,
  taskBoardStageOrder,
} from "../src/lib/task-board-columns";

const defaults = inboxStages.map((stage) => stage.id);
test.each([undefined, null, {}, "done", []])(
  "old or invalid preferences retain all stages: %j",
  (value) => {
    expect(taskBoardStageOrder(value)).toEqual(defaults);
  },
);
test("saved ordering keeps known stages once and restores missing stages", () => {
  expect(taskBoardStageOrder(["done", "bogus", "ready", "done", null])).toEqual([
    "done",
    "ready",
    "clarify",
    "running",
    "review",
  ]);
});
test("moving in either direction preserves hidden stages and never duplicates a stage", () => {
  const moved = moveTaskBoardStage(defaults, "clarify", "review");
  expect(moved).toEqual(["ready", "running", "review", "clarify", "done"]);
  expect(moveTaskBoardStage(moved, "clarify", "ready")).toEqual(defaults);
  expect(moveTaskBoardStage(defaults, "ready", "ready")).toEqual(defaults);
  expect(moveTaskBoardStage(defaults, "ready", "review")).toEqual([
    "clarify",
    "running",
    "review",
    "ready",
    "done",
  ]);
});
