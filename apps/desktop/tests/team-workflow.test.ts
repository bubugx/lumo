import { describe, expect, it } from "vitest";
import { teamRoleHistory, teamTaskMessages, teamWorkflow } from "../src/lib/team-workflow";
import type { Message, TeamRun, TeamTask } from "../src/lib/types";
const task = (id: string, extra: Partial<TeamTask> = {}): TeamTask => ({
  id,
  title: id,
  instruction: "",
  roleId: id,
  phase: "work",
  status: "pending",
  dependsOn: [],
  paths: [],
  access: "read",
  ...extra,
});
const run = (tasks: TeamTask[]): TeamRun => ({
  id: "team",
  coordinatorId: "lead",
  userMessageId: "u",
  status: "active",
  tasks,
});
describe("team workflow projection", () => {
  it("lays out parallel work, dependency joins, review and actual rework handoffs", () => {
    const graph = teamWorkflow(
      run([
        task("plan", { roleId: "lead", phase: "plan", status: "completed" }),
        task("a", { handoffFrom: ["plan"] }),
        task("b", { handoffFrom: ["plan"] }),
        task("c", { dependsOn: ["a", "b"] }),
        task("review", {
          roleId: "lead",
          phase: "review",
          handoffFrom: ["a", "b", "c"],
        }),
        task("fix", { roleId: "a", handoffFrom: ["review"] }),
        task("recheck", {
          roleId: "lead",
          phase: "review",
          handoffFrom: ["fix"],
        }),
      ]),
      ["lead", "a", "b", "c", "idle"],
    );
    const level = (id: string) => graph.nodes.find((n) => n.task.id === id)!.level;
    expect(level("a")).toBe(level("b"));
    expect(level("c")).toBeGreaterThan(level("a"));
    expect(level("review")).toBeGreaterThan(level("c"));
    expect(level("fix")).toBeGreaterThan(level("review"));
    expect(level("recheck")).toBeGreaterThan(level("fix"));
    expect(graph.edges).toContainEqual({
      from: "review",
      to: "fix",
      kind: "rework",
    });
    expect(graph.edges).toContainEqual({
      from: "c",
      to: "review",
      kind: "review",
    });
    expect(graph.roleIds).toContain("idle");
    expect(graph.cyclic).toBe(false);
  });
  it("does not invent links for old snapshots; preserves superseded tasks and exposes incomplete edges", () => {
    const graph = teamWorkflow(
      run([
        task("old", { status: "superseded" }),
        task("a", { dependsOn: ["absent"], dependencyCount: 3 }),
      ]),
      [],
    );
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toEqual([]);
    expect(graph.missing).toBe(3);
  });
  it("terminates on malformed cycles and does not overlap same-role nodes", () => {
    const graph = teamWorkflow(
      run([task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] })]),
      [],
    );
    expect(graph.cyclic).toBe(true);
    expect(graph.nodes.every((n) => Number.isFinite(n.y))).toBe(true);
    const same = teamWorkflow(
      run(Array.from({ length: 500 }, (_, i) => task(String(i), { roleId: "lead" }))),
      ["lead"],
    );
    expect(new Set(same.nodes.map((n) => n.y)).size).toBe(500);
  });
  it("keeps every guidance segment in order while excluding another run or task", () => {
    const m = (id: string, extra: Partial<Message> = {}): Message => ({
      id,
      role: "assistant",
      name: "成员",
      time: 1,
      blocks: [],
      teamRunId: "team",
      teamTaskId: "a",
      ...extra,
    });
    expect(
      teamTaskMessages(
        [
          m("old", { teamRunId: "other" }),
          m("first", { segmentClosed: true }),
          m("other", { teamTaskId: "b" }),
          m("latest"),
        ],
        "team",
        task("a"),
      ).map((m) => m.id),
    ).toEqual(["first", "latest"]);
  });
  it("summarizes actual simultaneous role activation and preserves role history across task runs", () => {
    const graph = teamWorkflow(
      run([
        task("plan", { roleId: "lead", phase: "plan", status: "completed" }),
        task("a", { roleId: "dev", handoffFrom: ["plan"], status: "running" }),
        task("b", { roleId: "qa", handoffFrom: ["plan"], status: "running" }),
      ]),
      ["lead", "dev", "qa"],
    );
    expect(graph.steps.map((s) => [s.level, s.active, s.roleCount])).toEqual([
      [0, false, 1],
      [1, true, 2],
    ]);
    const message = (
      id: string,
      roleId: string,
      teamRunId: string,
      teamTaskId: string,
    ): Message => ({
      id,
      role: "assistant",
      name: roleId,
      roleId,
      teamRunId,
      teamTaskId,
      teamTaskTitle: "验证文件预览",
      blocks: [],
      time: 1,
    });
    expect(
      teamRoleHistory(
        [
          message("first", "dev", "old", "fix"),
          message("other", "qa", "old", "qa"),
          message("steer", "dev", "old", "fix"),
          message("new", "dev", "team", "a"),
        ],
        "dev",
        "team",
      ).map((g) => ({ title: g.title, ids: g.messages.map((m) => m.id) })),
    ).toEqual([{ title: "验证文件预览", ids: ["first", "steer"] }]);
  });
});
