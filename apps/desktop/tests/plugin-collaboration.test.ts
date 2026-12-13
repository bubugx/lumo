import { expect, test } from "vitest";
import { collaborationSnapshot } from "../src/lib/plugin-collaboration";
import type { Session, Role } from "../src/lib/types";
import { recordTeamFrames } from "../src/lib/team-events";
test("collaboration projection is scoped to a team and excludes credentials, identity, thoughts and tool arguments", () => {
  const role = {
    id: "r",
    name: "成员",
    color: "#aaa",
    identity: "SECRET IDENTITY",
    profileId: "SECRET PROFILE",
  } as Role;
  const session = {
    id: "s",
    name: "群聊",
    mode: "team",
    roleIds: ["r"],
    messages: [
      {
        id: "m",
        name: "成员",
        role: "assistant",
        roleId: "r",
        time: 1,
        blocks: [
          { id: "t", type: "text", text: "可见输出" },
          { id: "p", type: "thought", text: "SECRET THOUGHT" },
          { id: "x", type: "tool", title: "读取文件", text: "SECRET ARGS" },
        ],
      },
    ],
  } as Session;
  expect(collaborationSnapshot(undefined, [role])).toBe(null);
  expect(collaborationSnapshot({ ...session, mode: "single" }, [role])).toBe(null);
  const result = collaborationSnapshot(session, [role]);
  expect(result?.messages[0].text).toBe("可见输出");
  expect(JSON.stringify(result)).not.toContain("SECRET");
  expect(result?.roles[0]).toEqual({ id: "r", name: "成员", color: "#aaa" });
});

test("automatic mode exposes actual assignments and context provenance without treating the library as participants", () => {
  const roles = ["lead", "builder", "idle"].map((id) => ({
    id,
    name: id,
    color: "#aaa",
    identity: "PRIVATE",
  })) as Role[];
  const session = {
    id: "s",
    name: "角色任务",
    mode: "team",
    roleIds: [],
    messages: [],
    teamRun: {
      id: "run",
      selectionMode: "auto",
      coordinatorId: "lead",
      memberIds: ["lead", "builder"],
      availableRoleIds: ["lead", "builder", "idle"],
      status: "active",
      tasks: [
        {
          id: "build",
          title: "实现",
          roleId: "builder",
          phase: "work",
          status: "running",
          dependsOn: [],
          contextSources: ["objective", "outcome:0"],
        },
      ],
      context: { policy: "task-isolated-recall", records: 5 },
    },
  } as unknown as Session;
  const snapshot = collaborationSnapshot(session, roles)!;
  expect(snapshot.version).toBe(2);
  expect(snapshot.availableRoleCount).toBe(3);
  expect(snapshot.roles.map((r) => r.id)).toEqual(["lead", "builder"]);
  expect(snapshot.activities.map((r) => r.roleId)).not.toContain("idle");
  expect(snapshot.run?.tasks[0].contextSources).toEqual(["objective", "outcome:0"]);
  expect(JSON.stringify(snapshot)).not.toContain("PRIVATE");
});

test("office receives public planning basis, shared brief and task stage", () => {
  const roles = [{ id: "lead", name: "统筹", identity: "PRIVATE", color: "#aaa" }] as Role[];
  const session = {
    mode: "team",
    roleIds: [],
    messages: [],
    teamRun: {
      id: "run",
      selectionMode: "auto",
      coordinatorId: "lead",
      status: "active",
      tasks: [{ id: "a", roleId: "lead", stage: "analysis", phase: "work", dependsOn: [] }],
      governance: {
        kind: "general",
        complexity: "standard",
        brief: "全局约定：保留中文城市名",
        reason: "按统计和文档能力分派",
        reviewerId: "qa",
        artifacts: [],
        finalArtifacts: [],
      },
    },
  } as unknown as Session;
  const snapshot = collaborationSnapshot(session, roles)!;
  expect(snapshot.run?.planning).toEqual({
    kind: "general",
    complexity: "standard",
    brief: "全局约定：保留中文城市名",
    reason: "按统计和文档能力分派",
    reviewerId: "qa",
  });
  expect(snapshot.run?.tasks[0].stage).toBe("analysis");
  expect(JSON.stringify(snapshot)).not.toContain("PRIVATE");
});

test("truncated relation counts survive snapshot and historical events even when status stays the same", () => {
  const initial = {
    id: "run",
    coordinatorId: "lead",
    status: "active",
    tasks: [
      {
        id: "join",
        roleId: "lead",
        title: "汇总",
        phase: "coordinate",
        status: "pending",
        dependsOn: ["a"],
        dependencyCount: 2,
        handoffFrom: ["plan"],
        handoffCount: 3,
      },
    ],
  } as Session["teamRun"];
  const previous = { ...initial!, timeline: recordTeamFrames(undefined, initial!, 10) };
  const next = {
    ...initial!,
    tasks: initial!.tasks.map((t) => ({ ...t, dependencyCount: 4, handoffCount: 5 })),
  };
  const timeline = recordTeamFrames(previous, next, 20);
  expect(timeline).toHaveLength(2);
  expect(timeline.map((f) => [f.at, f.dependencyCount, f.handoffCount])).toEqual([
    [10, 2, 3],
    [20, 4, 5],
  ]);
  const snapshot = collaborationSnapshot(
    {
      mode: "team",
      roleIds: [],
      messages: [],
      teamRun: { ...next, timeline },
    } as unknown as Session,
    [],
  )!;
  expect(snapshot.run?.tasks[0].dependencyCount).toBe(4);
  expect(snapshot.run?.tasks[0].handoffCount).toBe(5);
  expect(snapshot.run?.timeline[0].dependencyCount).toBe(2);
});
