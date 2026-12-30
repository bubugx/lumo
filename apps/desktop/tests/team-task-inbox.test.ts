import { expect, test } from "vitest";
import type { CollaborationState, CollaborationTask } from "@lumo/protocol/team-collaboration";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { teamTaskGroup, teamTaskGroupFields, teamTaskGroups } from "../src/lib/team-collaboration";
import {
  teamTaskBoardMove,
  teamTaskDeliveryPending,
  teamTaskInbox,
  teamTaskNeedsAttention,
} from "../src/lib/team-task-inbox";

const teamTask: CollaborationTask = {
  id: "shared",
  teamId: "team",
  title: "Implement report export",
  instruction: "Verify both formats",
  group: "Reports",
  type: "Change",
  createdBy: "owner",
  assigner: "owner",
  assignee: "worker",
  reviewer: "owner",
  stage: "running",
  revision: 3,
  updatedAt: 1,
  deliveries: [],
  threads: [],
  events: [],
};

const local: TaskInboxItem = {
  id: "local",
  revision: 4,
  title: "Old local title",
  instruction: "Run the checks",
  workspaceId: "project",
  agentId: "agent",
  profileId: "",
  permissionMode: "default",
  parameters: {},
  note: "",
  source: { kind: "manual", id: "manual", name: "Manual", eventId: "local" },
  state: "started",
  stage: "review",
  executionStatus: "completed",
  sessionId: "session",
  runId: "run",
  projectRequired: false,
  requiredParameters: [],
  createdAt: 1,
  updatedAt: 2,
};

const snapshot: CollaborationState = {
  enabled: true,
  connected: true,
  memberId: "worker",
  tasks: [teamTask],
  teams: [
    {
      id: "team",
      name: "Report team",
      members: [
        { id: "worker", name: "Worker", role: "member", updatedAt: 1 },
        { id: "owner", name: "Owner", role: "owner", updatedAt: 1 },
      ],
      groups: [],
      types: [],
    },
  ],
  bindings: [{ taskId: teamTask.id, localId: local.id, mode: "execution" }],
};

test("one visible group prefers explicit groups and includes only legacy types still in use", () => {
  const team = { ...snapshot.teams[0], groups: ["Reports"], types: ["Change", "Test", "Design"] };
  const legacy = { ...teamTask, group: "", type: "Test" };
  expect(teamTaskGroup(teamTask)).toBe("Reports");
  expect(teamTaskGroup(legacy)).toBe("Test");
  expect(
    teamTaskGroups(team, [
      teamTask,
      legacy,
      legacy,
      { ...legacy, teamId: "another-team", type: "Design" },
      { ...legacy, type: "" },
    ]),
  ).toEqual(["Reports", "Test"]);
});

test("one group selector can still write old types on a mixed-version team", () => {
  const team = { ...snapshot.teams[0], groups: ["Reports"], types: ["Change", "Test"] };
  expect(teamTaskGroupFields(team, "Test")).toEqual({ group: "", type: "Test" });
  expect(teamTaskGroupFields(team, "Reports", "Change")).toEqual({
    group: "Reports",
    type: "Change",
  });
  expect(teamTaskGroupFields(team, "", "Change")).toEqual({ group: "", type: "" });
  expect(teamTaskGroupFields({ ...team, groups: ["Test"] }, "Test")).toEqual({
    group: "Test",
    type: "",
  });
});

test("the task board keeps one team card before and after loading local execution", () => {
  const personal = { ...local, id: "personal", title: "Personal task" };
  expect(teamTaskInbox([personal], snapshot, true).rows.map((row) => row.id)).toEqual([
    "personal",
    "shared:shared",
  ]);

  const loaded = teamTaskInbox([personal, local], snapshot, true);
  expect(loaded.rows.map((row) => row.id)).toEqual(["personal", "local"]);
  expect(loaded.rows[1]).toMatchObject({
    stage: "running",
    title: teamTask.title,
    workspaceId: local.workspaceId,
    sessionId: local.sessionId,
    source: { kind: "team", name: "Report team" },
  });
  expect(loaded.byRow.get(local.id)?.execution).toBe(local);
  expect(local.stage).toBe("review");
  expect(teamTaskDeliveryPending(teamTask, local)).toBe(true);
});

test("the team view keeps its shared identity and hides unrelated or paused records from personal work", () => {
  const bystander = { ...snapshot, memberId: "observer" };
  expect(teamTaskInbox([local], bystander, true).rows).toEqual([]);
  expect(teamTaskInbox([local], bystander, true, "team").rows.map((row) => row.id)).toEqual([
    "shared:shared",
  ]);
  expect(teamTaskInbox([local], bystander, true, "other-team").rows).toEqual([]);
  expect(teamTaskInbox([local], { ...snapshot, enabled: false }, true).rows).toEqual([]);
  expect(teamTaskInbox([], snapshot, false).rows).toEqual([]);
});

test("local execution moves the team card immediately while shared progress is pending", () => {
  const ready = { ...teamTask, stage: "ready" } as const;
  const queued = { ...local, stage: "running", executionStatus: "queued" } as const;
  const beforeSync = { ...snapshot, tasks: [ready] };
  expect(teamTaskInbox([queued], beforeSync, true).rows[0].stage).toBe("running");
  expect(teamTaskInbox([queued], beforeSync, true, "team").rows[0].stage).toBe("running");
  expect(teamTaskInbox([], beforeSync, true).rows[0].stage).toBe("ready");
  expect(teamTaskNeedsAttention({ ...ready, stage: "clarify" }, "worker", queued)).toBe(false);
  expect(
    teamTaskInbox([queued], { ...beforeSync, tasks: [{ ...ready, stage: "done" }] }, true).rows[0]
      .stage,
  ).toBe("done");
});

test("offers and local delivery preparations belong to the assignee, submitted reviews to the reviewer", () => {
  const offered = { ...teamTask, stage: "offered" } as const;
  const review = { ...teamTask, stage: "review" } as const;
  expect(teamTaskNeedsAttention(offered, "owner")).toBe(false);
  expect(teamTaskNeedsAttention(offered, "worker")).toBe(true);
  expect(teamTaskNeedsAttention(teamTask, "worker", local)).toBe(true);
  expect(teamTaskNeedsAttention(review, "worker", local)).toBe(false);
  expect(teamTaskNeedsAttention(review, "owner")).toBe(true);
  expect(teamTaskNeedsAttention({ ...review, stage: "done" }, "owner")).toBe(false);
  expect(teamTaskNeedsAttention({ ...review, summaryOnly: true }, "owner")).toBe(false);
});

test("rework stays in the assignee's attention until native execution resumes", () => {
  const returned: CollaborationTask = {
    ...teamTask,
    stage: "ready",
    deliveries: [
      {
        version: 1,
        author: "worker",
        summary: "First delivery",
        artifacts: [],
        at: 1,
        verdict: "rework",
        feedback: "Check the CSV path too",
      },
    ],
  };
  expect(teamTaskNeedsAttention(returned, "worker", { ...local, stage: "ready" })).toBe(true);
  expect(
    teamTaskNeedsAttention(returned, "worker", {
      ...local,
      stage: "running",
      executionStatus: "running",
    }),
  ).toBe(false);
  expect(teamTaskNeedsAttention(returned, "owner", local)).toBe(false);
});

test("board moves accept offers and route execution through the assignee's local task", () => {
  const offered = { ...teamTask, stage: "offered" } as const;
  const owner = { ...snapshot, memberId: "owner" };
  expect(teamTaskBoardMove({ task: offered }, snapshot, "ready")).toBe("accept");
  expect(teamTaskBoardMove({ task: offered }, snapshot, "running")).toBeUndefined();
  expect(teamTaskBoardMove({ task: offered }, owner, "ready")).toBeUndefined();

  const ready = { ...teamTask, stage: "ready" } as const;
  const pending = { ...local, state: "pending", stage: "ready", agentId: "" } as const;
  expect(teamTaskBoardMove({ task: ready, execution: pending }, snapshot, "running")).toBe(
    "execute",
  );
  expect(teamTaskBoardMove({ task: ready, execution: pending }, snapshot, "clarify")).toBe(
    "execute",
  );
  expect(teamTaskBoardMove({ task: ready, execution: pending }, snapshot, "ready")).toBeUndefined();
  expect(teamTaskBoardMove({ task: ready, execution: local }, snapshot, "running")).toBeUndefined();
  expect(teamTaskBoardMove({ task: ready, execution: pending }, owner, "running")).toBeUndefined();
  const running = { ...local, stage: "running", executionStatus: "running" } as const;
  expect(teamTaskBoardMove({ task: teamTask, execution: running }, snapshot, "ready")).toBe(
    "execute",
  );
  expect(
    teamTaskBoardMove({ task: teamTask, execution: running }, snapshot, "review"),
  ).toBeUndefined();
});

test("board delivery and review keep the team's blockers, participants and approval steps", () => {
  const submitted: CollaborationTask = {
    ...teamTask,
    stage: "review",
    deliveries: [
      { version: 1, author: "worker", summary: "Report exported", artifacts: [], at: 2 },
    ],
  };
  const owner = { ...snapshot, memberId: "owner" };
  expect(teamTaskBoardMove({ task: teamTask, execution: local }, snapshot, "review")).toBe(
    "deliver",
  );
  expect(teamTaskBoardMove({ task: teamTask, execution: local }, snapshot, "done")).toBeUndefined();
  expect(teamTaskBoardMove({ task: submitted }, snapshot, "done")).toBeUndefined();
  expect(teamTaskBoardMove({ task: submitted }, owner, "done")).toBe("review");
  expect(teamTaskBoardMove({ task: submitted }, owner, "running")).toBeUndefined();
  const child = { ...teamTask, id: "child", parentId: teamTask.id };
  expect(
    teamTaskBoardMove({ task: submitted }, { ...owner, tasks: [submitted, child] }, "done"),
  ).toBeUndefined();
  expect(
    teamTaskBoardMove({ task: { ...submitted, summaryOnly: true } }, owner, "done"),
  ).toBeUndefined();
  expect(teamTaskBoardMove({ task: submitted }, { ...owner, teams: [] }, "done")).toBeUndefined();
});
