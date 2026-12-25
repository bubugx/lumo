// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { SchedulesPage } from "../src/components/Schedules";
import { useHub } from "../src/lib/store";
import type { ScheduledTask } from "../src/lib/types";

test("each schedule card can submit while another card is saving or running", async () => {
  const createPlan = (id: string, name: string): ScheduledTask => ({
    id,
    name,
    prompt: name,
    agentId: "codex",
    profileId: "",
    workspaceId: "",
    permissionMode: "ask",
    enabled: false,
    frequency: "interval",
    intervalMinutes: 10,
    time: "09:00",
    nextRun: 0,
    runs: [],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const previous = useHub.getState();
  const firstSave = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const save = vi.fn(async () => {}).mockReturnValueOnce(firstSave.promise);
  const send = vi.fn<(prompt: string) => Promise<void>>(() => finish.promise);
  useHub.setState({
    schedules: [createPlan("plan-a", "计划甲"), createPlan("plan-b", "计划乙")],
    sessions: [],
    save,
    send,
  });
  const runButton = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[title="立即运行 ${name}"]`)!;
  try {
    await act(async () => root.render(createElement(SchedulesPage)));
    await act(async () => runButton("计划甲").click());
    expect(runButton("计划甲").getAttribute("aria-busy")).toBe("true");
    expect(runButton("计划乙").disabled).toBe(false);

    await act(async () => runButton("计划乙").click());
    expect(send.mock.calls.map(([prompt]) => prompt)).toEqual(["计划乙"]);
    expect(runButton("计划乙").getAttribute("aria-busy")).not.toBe("true");
    expect(runButton("计划乙").disabled).toBe(true);
    expect(runButton("计划甲").getAttribute("aria-busy")).toBe("true");

    await act(async () => firstSave.resolve());
    expect(send.mock.calls.map(([prompt]) => prompt)).toEqual(["计划乙", "计划甲"]);
    expect(runButton("计划甲").getAttribute("aria-busy")).not.toBe("true");
    expect(runButton("计划甲").disabled).toBe(true);
  } finally {
    await act(async () => {
      firstSave.resolve();
      finish.resolve();
    });
    await act(async () => root.unmount());
    useHub.setState(previous, true);
    container.remove();
    vi.unstubAllGlobals();
  }
});
