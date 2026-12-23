import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHub } from "../src/lib/store";
import {
  consumeTeamConcurrency,
  resolveTeamConcurrency,
  saveTeamConcurrency,
  useNextTeamConcurrency,
} from "../src/lib/team-concurrency";
import type { Session, TeamConcurrency } from "../src/lib/types";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call,
  uid: () => crypto.randomUUID(),
  errorText: String,
}));

const get = useHub.getState;
const initial = get();
const custom = (limit: number): TeamConcurrency => ({ mode: "custom", limit });
const effective = (index = 0) => resolveTeamConcurrency(get(), get().sessions[index]);
const saved = () =>
  call.mock.calls.filter(([command]) => command === "save_state").at(-1)?.[1].snapshot;
beforeEach(() => {
  call.mockReset();
  useHub.setState({
    ...initial,
    sessions: ["one", "two"].map(
      (id) =>
        ({
          id,
          mode: "team",
          status: "idle",
          messages: [],
          teamRun: { id: "running", status: "active", concurrency: custom(2), tasks: [] },
        }) as unknown as Session,
    ),
    ready: true,
  });
});
afterEach(() => {
  useNextTeamConcurrency.setState(new Map(), true);
  useHub.setState(initial);
});

describe("team concurrency settings", () => {
  it("defaults old snapshots to automatic and rejects malformed overrides", () => {
    expect(resolveTeamConcurrency({})).toEqual({ mode: "auto" });
    expect(
      resolveTeamConcurrency({ teamConcurrency: custom(6) }, { teamConcurrency: custom(0) }),
    ).toEqual(custom(6));
  });

  it("persists global and session policies separately without changing the active run", async () => {
    await saveTeamConcurrency(get, custom(256));
    expect(saved().teamConcurrency).toEqual(custom(256));
    expect(effective()).toEqual(custom(256));
    await saveTeamConcurrency(get, custom(1), "one");
    expect(saved().sessions[0].teamConcurrency).toEqual(custom(1));
    expect(saved().sessions[0].teamRun.concurrency).toEqual(custom(2));
    await saveTeamConcurrency(get, { mode: "unlimited" });
    expect(effective()).toEqual(custom(1));
    expect(effective(1)).toEqual({ mode: "unlimited" });
    await saveTeamConcurrency(get, undefined, "one");
    expect(effective()).toEqual({ mode: "unlimited" });
    expect(saved().sessions[0].teamConcurrency).toBeUndefined();
  });

  it("applies a temporary override only once in the chosen session and ignores late receipts", async () => {
    await saveTeamConcurrency(get, custom(6), "one");
    await saveTeamConcurrency(get, custom(12), "one", true);
    const first = effective();
    expect(first).toEqual(custom(12));
    expect(effective(1)).toEqual({ mode: "auto" });
    await saveTeamConcurrency(get, custom(12), "one", true);
    consumeTeamConcurrency("one", first);
    expect(effective()).toEqual(custom(12));
    expect(call).toHaveBeenCalledTimes(1);
    expect(saved().sessions[0].teamConcurrency).toEqual(custom(6));
    consumeTeamConcurrency("one", effective());
    expect(effective()).toEqual(custom(6));
  });

  it("cancels a temporary policy without replacing session settings", async () => {
    await saveTeamConcurrency(get, { mode: "unlimited" }, "one", true);
    await saveTeamConcurrency(get, undefined, "one", true);
    expect(effective()).toEqual({ mode: "auto" });
    expect(call).not.toHaveBeenCalled();
  });

  it("refuses impossible limits or a missing session without writing", async () => {
    for (const invalid of [0, -1, 1.5, 257, Number.NaN, Infinity]) {
      await expect(saveTeamConcurrency(get, custom(invalid))).rejects.toThrow("整数");
    }
    await expect(saveTeamConcurrency(get, custom(1), "deleted")).rejects.toThrow("会话");
    expect(call).not.toHaveBeenCalled();
  });

  it("restores the prior policy after a failed save while retaining incoming events", async () => {
    await saveTeamConcurrency(get, custom(7), "one");
    call.mockImplementationOnce(async () => {
      useHub.setState({ sessions: get().sessions.map((s) => ({ ...s, name: "updated" })) });
      throw Error("failed");
    });
    await expect(saveTeamConcurrency(get, custom(1), "one")).rejects.toThrow("failed");
    expect(effective()).toEqual(custom(7));
    expect(get().sessions[0].name).toBe("updated");
    await get().save();
    expect(saved().sessions[0].teamConcurrency).toEqual(custom(7));
  });
});
