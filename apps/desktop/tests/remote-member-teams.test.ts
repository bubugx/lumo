import { beforeEach, expect, it, vi } from "vitest";
import { manageRemoteMemberTeams } from "../src/lib/remote-member-teams";
import {
  emptyCollaboration,
  type CollaborationState,
  type CollaborationTask,
} from "@lumo/protocol/team-collaboration";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call }));
vi.mock("../src/lib/team-collaboration", () => ({
  setCollaborationEnabled: (enabled: boolean) =>
    call("team_collaboration_set_enabled", { enabled }),
  teamsWithAccess: (state: CollaborationState) =>
    state.teams.filter((team) =>
      team.members.some((member) => member.id === state.memberId && !member.accessDisabled),
    ),
}));

let state: CollaborationState;
const task: CollaborationTask = {
  id: "assigned-task",
  teamId: "my-team",
  title: "Check the release",
  instruction: "Shared instructions",
  group: "",
  type: "",
  createdBy: "owner",
  assigner: "owner",
  assignee: "member",
  reviewer: "owner",
  stage: "offered",
  revision: 1,
  updatedAt: 1,
  threads: [],
  deliveries: [],
  events: [],
  contexts: [{ id: "note", source: "owner", title: "Private note", reader: "member", expires: 1 }],
};
beforeEach(() => {
  state = {
    ...emptyCollaboration(),
    enabled: true,
    memberId: "member",
    teams: [
      {
        id: "my-team",
        name: "QA",
        members: [
          { id: "member", name: "Member", avatar: "encoded", role: "member", updatedAt: 0 },
        ],
        groups: [],
        types: [],
      },
      { id: "other-team", name: "Other", members: [], groups: [], types: [] },
    ],
    tasks: [task, { ...task, id: "other-task", teamId: "other-team" }],
    bindings: [{ taskId: task.id, localId: "execution-id", mode: "execution" }],
  };
  call
    .mockReset()
    .mockImplementation(async (method) =>
      method === "team_collaboration_state"
        ? state
        : { result: { teamId: "my-team" }, inviteCode: "private" },
    );
});

it("returns task summaries in pages and keeps context grants out of the phone response", async () => {
  state.tasks.push(
    ...Array.from({ length: 30 }, (_, index) => ({ ...task, id: `older-${index}`, updatedAt: 0 })),
  );
  const first = await manageRemoteMemberTeams("member_teams_list", { filter: "action" });
  expect(first).toMatchObject({
    teams: [{ id: "my-team", name: "QA" }],
    total: 31,
    tasks: [{ id: task.id }, ...Array.from({ length: 29 }, () => expect.any(Object))],
  });
  expect(JSON.stringify(first)).not.toMatch(/Shared instructions|Private note|encoded/);
  const last = await manageRemoteMemberTeams("member_teams_list", { filter: "action", offset: 30 });
  expect(last).toMatchObject({ tasks: [expect.any(Object)] });
  state.tasks[0] = { ...task, stage: "ready" };
  const detail = await manageRemoteMemberTeams("member_team_task_get", { id: task.id });
  expect(detail).toMatchObject({
    task: { instruction: task.instruction },
    localId: "execution-id",
  });
  expect(detail).not.toHaveProperty("task.contexts");
  state.tasks[0] = { ...state.tasks[0], assignmentRevision: 4 };
  const reassigned = await manageRemoteMemberTeams("member_team_task_get", { id: task.id });
  expect(reassigned).toMatchObject({ localId: undefined });
});

it("rejects another team's task and restricts disabled memberships to their own membership summary", async () => {
  await expect(
    manageRemoteMemberTeams("member_team_task_get", { id: "other-task" }),
  ).rejects.toThrow("无法查看");
  state.teams[0].members[0].accessDisabled = true;
  await expect(manageRemoteMemberTeams("member_team_task_get", { id: task.id })).rejects.toThrow(
    "无法查看",
  );
  await expect(manageRemoteMemberTeams("member_teams_list", {})).resolves.toMatchObject({
    accessDisabled: true,
    tasks: [],
  });
  state.enabled = false;
  await expect(manageRemoteMemberTeams("member_teams_list", {})).resolves.toMatchObject({
    enabled: false,
    teams: [],
    tasks: [],
  });
});

it("distinguishes withdrawn subtasks from offers without returning private child details", async () => {
  state.tasks.push({ ...task, id: "child", parentId: task.id, assignee: "" });
  const detail = await manageRemoteMemberTeams("member_team_task_get", { id: task.id });
  expect(detail).toHaveProperty("children", [
    { id: "child", title: task.title, stage: "offered", assignee: "" },
  ]);
});

it("rejects private-context actions before invoking the Host and forwards only team command receipts", async () => {
  for (const action of ["share-context", "revoke-context", "member-role", "remove-member"]) {
    await expect(
      manageRemoteMemberTeams("member_teams_command", { request: { action, commandId: "test" } }),
    ).rejects.toThrow("不支持");
  }
  await expect(manageRemoteMemberTeams("member_team_context_read", { id: "note" })).rejects.toThrow(
    "不支持",
  );
  expect(call).not.toHaveBeenCalled();
  const request = { action: "accept", taskId: task.id, revision: 1, commandId: "sample" };
  await expect(manageRemoteMemberTeams("member_teams_command", { request })).resolves.toEqual({
    teamId: "my-team",
  });
  expect(call).toHaveBeenCalledWith("team_collaboration_command", { request, localId: undefined });
});

it("returns the authoritative task revision in mutation receipts without forwarding the whole team state", async () => {
  const request = { action: "progress", taskId: task.id, revision: 1, commandId: "update" };
  call.mockResolvedValueOnce({
    result: { teamId: "my-team", taskId: task.id },
    state: { ...state, tasks: [{ ...task, revision: 2, stage: "ready" }] },
  });
  const receipt = await manageRemoteMemberTeams("member_teams_command", { request });
  expect(receipt).toMatchObject({
    taskId: task.id,
    detail: { task: { revision: 2, stage: "ready" }, localId: "execution-id" },
  });
  expect(receipt).not.toHaveProperty("detail.task.contexts");
  expect(receipt).not.toHaveProperty("state");
});

it("forwards comment replies and group discussion posts with their exact target identifiers", async () => {
  const reply = {
    action: "reply-comment",
    taskId: task.id,
    replyTo: "comment-2",
    text: "Reply",
    commandId: "reply-id",
  };
  await manageRemoteMemberTeams("member_teams_command", { request: reply });
  expect(call).toHaveBeenLastCalledWith("team_collaboration_command", {
    request: reply,
    localId: undefined,
  });

  const topic = {
    action: "discuss-in-chat",
    taskId: task.id,
    title: "Topic",
    text: "Details",
    blocking: false,
    commandId: "topic-id",
  };
  call.mockResolvedValueOnce({
    result: { teamId: "my-team", taskId: task.id, messageId: "topic-id" },
    state,
  });
  await expect(
    manageRemoteMemberTeams("member_teams_command", { request: topic }),
  ).resolves.toMatchObject({ messageId: "topic-id", detail: { task: { id: task.id } } });
  expect(call).toHaveBeenLastCalledWith("team_collaboration_command", {
    request: topic,
    localId: undefined,
  });
});
