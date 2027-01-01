import { describe, expect, it } from "vitest";
import { projectTeam } from "../src/lib/host-team";
import type { Message, Session, TeamRun } from "../src/lib/types";
const session: Session = {
  id: "s",
  name: "群聊",
  workspaceId: "w",
  agentId: "codex",
  profileId: "",
  mode: "team",
  roleIds: ["lead"],
  messages: [],
  nativeIds: {},
  status: "idle",
  created: 1,
};
const team: TeamRun = {
  id: "team",
  userMessageId: "u",
  coordinatorId: "lead",
  status: "active",
  tasks: [],
  hostManaged: true,
};
const event = (revision = 1, sequence: number | undefined = 1, id = "team") => ({
  kind: "team.state",
  sessionId: "s",
  sequence,
  data: {
    id,
    sessionId: "s",
    revision,
    teamRun: { ...team, id },
    execution: null,
    status: "thinking",
  },
});
const assistant: Message = {
  id: "a",
  runId: "r",
  role: "assistant",
  name: "协调者",
  time: 1,
  blocks: [],
  status: "thinking",
  teamRunId: "team",
};
describe("host team projections", () => {
  it("uses revisions and global sequence to reject stale IPC/snapshots from historical teams", () => {
    let states = projectTeam([session], event(8, 10));
    states = projectTeam(states, event(1, 12, "new"));
    expect(projectTeam(states, event(9, 11))[0].teamRun?.id).toBe("new");
    expect(projectTeam(states, event(9, undefined))[0].teamRun?.id).toBe("new");
    expect(projectTeam(states, event(0, 14, "new"))[0].teamRun?.id).toBe("new");
  });
  it("retains a team's result without overwriting the current Agent turn", () => {
    const completed = { ...team, status: "complete" } as const;
    const switched = {
      ...session,
      mode: "single",
      status: "thinking",
      teamRun: completed,
    } as const;
    const latest = event(2, 2);
    const states = projectTeam([switched], {
      ...latest,
      data: { ...latest.data, teamRun: completed, status: "completed" },
    });
    expect(states[0]).toMatchObject({ mode: "single", status: "thinking", teamRun: completed });
    expect(projectTeam(states, event(3, 3, "older-team"))).toEqual(states);
  });
  it("does not dispatch during replay and deduplicates assistants and guidance by ID", () => {
    const e = {
      kind: "team.turn",
      sessionId: "s",
      data: { message: assistant },
    };
    let states = projectTeam([session], e);
    states = projectTeam(states, e);
    const user = { ...assistant, id: "user", role: "user", runId: undefined };
    states = projectTeam(states, {
      ...e,
      kind: "team.guidance",
      data: { message: user },
    });
    states = projectTeam(states, {
      ...e,
      kind: "team.guidance",
      data: { message: user },
    });
    expect(states[0].messages.map((m) => m.id)).toEqual(["a", "user"]);
  });
  it("a member finishing cannot stop a newer member or clear its approval", () => {
    let states = projectTeam(
      [
        {
          ...session,
          status: "approval",
          messages: [
            assistant,
            {
              ...assistant,
              id: "b",
              runId: "r2",
              status: "approval",
              approval: {
                id: "approval",
                title: "allow",
                input: null,
                question: false,
              },
            },
          ],
        },
      ],
      {
        kind: "team.finished",
        sessionId: "s",
        data: { runId: "r", status: "completed" },
      },
    );
    expect(states[0].status).toBe("approval");
    expect(states[0].messages[1].approval?.id).toBe("approval");
    states = projectTeam(states, event());
    expect(states[0].status).toBe("approval");
  });
  it("keeps the queued execution directory and updates its host receipt for only the finished run", () => {
    const dispatched: Message = {
      ...assistant,
      teamExecutionSite: {
        runId: "r",
        directory: "/recorded/project",
        isolation: "project",
        locationSource: "queue",
        additionalDirectories: ["/recorded/extension"],
        verification: { status: "accepted", at: 20, source: "queue" },
      },
    };
    const historical = { ...dispatched, id: "old", runId: "old" };
    const updated = projectTeam([{ ...session, messages: [historical, dispatched] }], {
      kind: "team.finished",
      sessionId: "s",
      at: 37,
      data: { runId: "r", status: "completed" },
    })[0];
    expect(updated.messages[0]).toBe(historical);
    expect(updated.messages[1].teamExecutionSite).toEqual({
      ...dispatched.teamExecutionSite,
      verification: { status: "completed", at: 37, source: "run" },
    });
  });
  it("projects files through the same message segment and clears a completed goal", () => {
    let states = projectTeam(
      [
        {
          ...session,
          messages: [assistant],
          execution: {
            id: "goal",
            kind: "goal",
            objective: "test",
            status: "active",
            createdAt: 1,
            elapsedMs: 0,
            iterations: 0,
            hostManaged: true,
          },
        },
      ],
      {
        kind: "team.files",
        sessionId: "s",
        data: {
          runId: "r",
          files: [{ path: "src/main.ts", status: "modified", added: 3, removed: 1 }],
        },
      },
    );
    expect(states[0].messages[0].fileChanges?.[0].path).toBe("src/main.ts");
    states = projectTeam(states, {
      ...event(),
      data: {
        ...event().data,
        teamRun: { ...team, status: "complete" },
        status: "completed",
      },
    });
    expect(states[0].execution).toBeUndefined();
    expect(states[0].status).toBe("completed");
  });
});
it("inserts a historical team replay beside its original user turn", () => {
  const user = (id: string) => ({ id, role: "user" as const, name: "你", time: 1, blocks: [] });
  const view = {
    ...session,
    messages: [user("old"), user("later")],
    teamRun: { ...team, userMessageId: "old" },
  };
  const message = { ...assistant, id: "historical-reply", teamRunId: "team" };
  const updated = projectTeam([view], { kind: "team.turn", sessionId: "s", data: { message } })[0];
  expect(updated.messages.map((m) => m.id)).toEqual(["old", "historical-reply", "later"]);
});
