import { expect, it } from "vitest";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { taskInboxNeedsAttention } from "../src/lib/task-inbox-attention";

it("counts real review and permission requests without counting accepted manual records as pending", () => {
  const item = { state: "pending", stage: "done", recordedStage: "done" } as TaskInboxItem;
  expect(taskInboxNeedsAttention(item)).toBe(false);
  expect(taskInboxNeedsAttention({ ...item, stage: "review", recordedStage: "review" })).toBe(true);
  expect(
    taskInboxNeedsAttention({
      ...item,
      state: "started",
      recordedStage: undefined,
      stage: "running",
      executionStatus: "running",
    }),
  ).toBe(false);
  expect(
    taskInboxNeedsAttention({
      ...item,
      state: "started",
      recordedStage: undefined,
      stage: "running",
      executionWaiting: "permission",
    }),
  ).toBe(true);
  expect(taskInboxNeedsAttention({ ...item, state: "dismissed", stage: "ready" })).toBe(false);
});

it("includes queue confirmation in attention even when the task allows automatic execution", () => {
  const item = { state: "pending", stage: "ready", automation: { enabled: true } } as TaskInboxItem;
  expect(taskInboxNeedsAttention(item)).toBe(false);
  expect(
    taskInboxNeedsAttention({
      ...item,
      management: { queueConfirmationRequired: true } as TaskInboxItem["management"],
    }),
  ).toBe(true);
});
