import { expect, it } from "vitest";
import { goalBlocker, reconcileCompletedExecution } from "../src/lib/execution";
import { projectExecution } from "../src/lib/host-execution";
import type { Session } from "../src/lib/types";

function session(): Session {
  return {
    id: "s",
    name: "goal",
    workspaceId: "",
    agentId: "codex",
    profileId: "",
    mode: "single",
    roleIds: [],
    nativeIds: {},
    created: 1,
    status: "completed",
    execution: {
      id: "goal",
      kind: "goal",
      objective: "implement",
      status: "error",
      createdAt: 1,
      elapsedMs: 10,
      iterations: 1,
      hostManaged: true,
    },
    messages: [
      {
        id: "retry",
        role: "assistant",
        name: "Agent",
        time: 2,
        runId: "retry-run",
        executionId: "goal",
        status: "completed",
        blocks: [{ id: "text", type: "text", text: "Verified\n<lumo-goal>complete</lumo-goal>" }],
      },
    ],
  };
}
it("clears a failed goal after a matching successful continuation, including stale host replay", () => {
  const saved = session();
  expect(reconcileCompletedExecution(saved).execution).toBeUndefined();
  const projected = projectExecution([saved], {
    sessionId: "s",
    kind: "execution.state",
    data: { id: "goal", execution: saved.execution, status: "error" },
  });
  expect(projected[0].execution).toBeUndefined();
});
it.each(["other goal", "failed reply", "unfinished reply", "paused task", "loop task"])(
  "does not erase %s",
  (kind) => {
    const saved = session();
    if (kind === "other goal") saved.messages[0].executionId = "other";
    if (kind === "failed reply") saved.messages[0].status = "error";
    if (kind === "unfinished reply") saved.messages[0].blocks[0].text += "\nStill working";
    if (kind === "paused task") saved.execution!.status = "paused";
    if (kind === "loop task") saved.execution!.kind = "loop";
    expect(reconcileCompletedExecution(saved)).toBe(saved);
  },
);
it("preserves a new running message when completion of the old goal is projected", () => {
  const saved = session();
  saved.status = "thinking";
  saved.messages.push({
    ...saved.messages[0],
    id: "new",
    runId: "new-run",
    status: "thinking",
    blocks: [],
  });
  const projected = projectExecution([saved], {
    sessionId: "s",
    kind: "execution.state",
    data: { id: "goal", execution: null, status: "completed" },
  });
  expect(projected[0].execution).toBeUndefined();
  expect(projected[0].status).toBe("thinking");
});

it("reads the blocker attached to a final blocked marker", () => {
  expect(
    goalBlocker(
      "Android 已验收。\n\n阻塞原因：缺少 iOS 模拟器。\n\n<lumo-goal>blocked</lumo-goal>",
    ),
  ).toBe("缺少 iOS 模拟器。");
  expect(goalBlocker("Blocker: No simulator.\r\n<lumo-goal>blocked</lumo-goal>")).toBe(
    "No simulator.",
  );
  expect(goalBlocker("Blocker: No simulator.\n<lumo-goal>complete</lumo-goal>")).toBeUndefined();
  expect(goalBlocker("A legacy reply.\n<lumo-goal>blocked</lumo-goal>")).toBeUndefined();
});
