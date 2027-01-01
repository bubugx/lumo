import { expect, test } from "vitest";
import { collaborationSnapshot } from "../src/lib/plugin-collaboration";
import type { Session, Role } from "../src/lib/types";
import { recordTeamFrames } from "../src/lib/team-events";
import { collaborationRequests, executionProjection } from "../src/lib/collaboration-data";
import { navigateCollaboration } from "../src/lib/collaboration-actions";
import { useMessageFocus } from "../src/lib/message-focus";
import type { Hub } from "../src/lib/hub-types";

function roleExecutionFixture() {
  const session = {
    id: "roles",
    mode: "team",
    collaborationView: "summary",
    roleIds: ["builder"],
    messages: [
      {
        id: "old-reply",
        role: "assistant",
        teamTaskId: "build",
        teamRunId: "team",
        roleId: "builder",
        runId: "old-attempt",
        status: "approval",
        approval: { id: "old", question: false, input: "PRIVATE", title: "PRIVATE" },
      },
      {
        id: "current-reply",
        role: "assistant",
        teamTaskId: "build",
        teamRunId: "team",
        roleId: "builder",
        runId: "current-attempt",
        status: "approval",
        approval: { id: "question-a", question: true, input: "PRIVATE", title: "PRIVATE" },
      },
      {
        id: "bare-status",
        role: "assistant",
        status: "approval",
        runId: "unrelated",
      },
    ],
    teamRun: {
      id: "team",
      status: "active",
      tasks: [
        {
          id: "build",
          title: "Compile",
          roleId: "builder",
          status: "running",
          messageId: "current-reply",
        },
      ],
      governance: {
        interaction: { id: "stored-team-question", kind: "question", requestedBy: "lead" },
      },
    },
  } as unknown as Session;
  const roles = [
    { id: "builder", name: "Engineer" },
    { id: "lead", name: "Coordinator" },
  ] as Role[];
  return { session, roles };
}

test("only actionable approvals from the current attempt and waiting governance are projected", () => {
  const { session, roles } = roleExecutionFixture();
  const requests = collaborationRequests(session, roles);
  expect(
    requests.map(({ id, kind, roleName, taskTitle }) => ({ id, kind, roleName, taskTitle })),
  ).toEqual([
    {
      id: "approval:current-reply:question-a",
      kind: "question",
      roleName: "Engineer",
      taskTitle: "Compile",
    },
  ]);
  expect(JSON.stringify(requests)).not.toContain("PRIVATE");
  session.messages[1].approval!.question = false;
  session.teamRun!.status = "waiting";
  expect(
    collaborationRequests(session, roles).map((request) => [request.kind, request.roleName]),
  ).toEqual([
    ["permission", "Engineer"],
    ["question", "Coordinator"],
  ]);
  session.messages[1].finishedAt = 40;
  session.teamRun!.status = "complete";
  expect(collaborationRequests(session, roles)).toEqual([]);
});

test("a replaced request cannot focus its successor and returns never fall back to a newer attempt", async () => {
  const { session, roles } = roleExecutionFixture();
  const hub = {
    activeSession: session.id,
    sessions: [session],
    roles,
    update: (data) => Object.assign(hub, data),
  } satisfies Partial<Hub>;
  const request = {
    action: "focus",
    requestId: "approval:current-reply:question-a",
    taskId: "build",
    attemptId: "current-attempt",
  };
  await expect(
    navigateCollaboration(hub as Hub, { ...request, attemptId: "old-attempt" }),
  ).rejects.toThrow();
  session.messages[1].approval!.id = "question-b";
  await expect(navigateCollaboration(hub as Hub, request)).rejects.toThrow();
  await navigateCollaboration(hub as Hub, {
    ...request,
    requestId: "approval:current-reply:question-b",
  });
  expect(useMessageFocus.getState()).toMatchObject({
    messageId: "current-reply",
    target: { approvalId: "question-b" },
  });
  expect(hub.sessions[0].collaborationView).toBe("full");
  await expect(
    navigateCollaboration(hub as Hub, {
      action: "source-session",
      taskId: "build",
      attemptId: "missing",
    }),
  ).rejects.toThrow();
  await navigateCollaboration(hub as Hub, {
    action: "source-session",
    taskId: "build",
    attemptId: "old-attempt",
  });
  expect(useMessageFocus.getState()).toMatchObject({ messageId: "old-reply", target: "message" });
  useMessageFocus.setState({ sessionId: "", messageId: "" });
});

test("a recovered old message cannot become the current native attempt in the console", () => {
  const { session, roles } = roleExecutionFixture();
  session.messages = session.messages.map((message, index) => ({
    ...message,
    blocks: [],
    time: index,
  }));
  session.teamRun!.collaboration = {
    attempts: [{ attemptId: "current-attempt", taskId: "build", createdAt: 1 }],
  } as NonNullable<NonNullable<Session["teamRun"]>["collaboration"]>;
  const snapshot = collaborationSnapshot(session, roles)!;
  expect(snapshot.attempts.map((attempt) => attempt.id)).toEqual([
    "current-attempt",
    "old-attempt",
  ]);
  expect(snapshot.run?.tasks[0].attemptId).toBe("current-attempt");
  expect(snapshot.capabilities.exactExecutionNavigation).toBe(true);
});

test("isolated attempt paths and confirmed remote verification are scoped to actual recorded attempts", () => {
  const { session } = roleExecutionFixture();
  session.teamRun!.collaboration = {
    policy: "git-task-isolated",
    sourceRoot: "/source",
    attempts: [
      {
        attemptId: "current-attempt",
        taskId: "build",
        roleId: "builder",
        deviceId: "local",
        workingDirectory: "/workcopies/current",
        workcopyId: "workcopy-100",
        state: "finished",
        resultStatus: "succeeded",
        createdAt: 50,
        finishedAt: 100,
        inputManifestIds: [],
        contextSources: [],
      },
      {
        attemptId: "readonly-attempt",
        taskId: "review",
        roleId: "builder",
        deviceId: "local",
        workingDirectory: "/source",
        workcopyId: "source-readonly-200",
        state: "prepared",
        createdAt: 150,
        inputManifestIds: [],
        contextSources: [],
      },
    ],
    remoteExecutions: [
      {
        localTaskId: "build",
        localAttemptId: "current-attempt",
        deviceTaskId: "remote-task",
        deviceId: "paired",
        remoteSessionId: "remote-session",
        confirmationReceivedAt: 200,
        confirmation: {
          taskId: "remote-task",
          sessionId: "remote-session",
          terminalState: "cancelled",
          quiescent: true,
          receiptId: "remote-attempt",
        },
      },
    ],
    manifests: [],
  };
  const remote = {
    id: "remote-task",
    deviceId: "paired",
    deviceName: "Paired host",
    workspaceId: "paired-project",
    agentId: "codex",
    instruction: "Check the build",
    status: "error" as const,
    sessionId: "remote-session",
    execution: { taskId: "build", workflowId: "team", sourceAttemptId: "current-attempt" },
  };
  const runs = [
    {
      id: "remote-coordination",
      created: 1,
      title: "Build verification",
      aggregate: false,
      origin: {
        sessionId: session.id,
        userMessageId: "u",
        sessionName: "Team",
        deviceName: "Local",
      },
      tasks: [remote],
    },
  ];
  const getSites = () =>
    Object.fromEntries(
      executionProjection(session, [], {
        deviceRuns: runs,
        projectPath: "/new-project",
      }).attempts.map((attempt) => [attempt.id, attempt.executionSite]),
    );
  expect(getSites()).toMatchObject({
    "current-attempt": {
      directory: "/workcopies/current",
      isolation: "worktree",
      verification: { status: "succeeded", source: "run", at: 100 },
    },
    "readonly-attempt": {
      directory: "/source",
      isolation: "project",
      verification: { status: "preparing", source: "queue", at: 150 },
    },
    "remote-task": {
      runId: "remote-attempt",
      isolation: "unknown",
      verification: { status: "cancelled", source: "control", at: 200 },
    },
  });
  expect(getSites()["old-attempt"]).toBeUndefined();
  expect(getSites()["remote-task"]?.directory).toBeUndefined();
  remote.execution.sourceAttemptId = "older-attempt";
  expect(getSites()["remote-task"]).toBeUndefined();
});

test("handoffs use host outcome identities and distinguish provided context from dependencies", () => {
  const source = { id: "draft", title: "草稿", roleId: "author", status: "completed" };
  const session = {
    id: "s",
    messages: [],
    teamRun: {
      tasks: [
        source,
        { id: "review", status: "pending", handoffFrom: ["draft"], contextSources: ["outcome:4"] },
        { id: "older", status: "completed", contextSources: ["outcome:1"] },
        { id: "unrelated", status: "pending", contextSources: ["outcome:draft"] },
      ],
      context: {
        outcomes: [
          { id: "outcome:1", taskId: "draft", succeeded: true, checkpoint: true },
          { id: "outcome:4", taskId: "draft", succeeded: true, checkpoint: false },
        ],
      },
    },
  } as unknown as Session;
  const handoff = executionProjection(session, []).handoffs[0];
  expect(handoff.id).toBe("outcome:4");
  expect(handoff.toTaskIds).toEqual(["review"]);
  expect(handoff.providedToTaskIds).toEqual(["review"]);
  delete session.teamRun!.context;
  expect(executionProjection(session, []).handoffs[0].providedToTaskIds).toEqual([]);
});

test("ordinary conversations expose only their own real remote attempts and no unrelated device records", () => {
  const session = {
    id: "s",
    name: "远端工作",
    mode: "single",
    workspaceId: "p",
    roleIds: [],
    messages: [
      {
        id: "reply",
        role: "assistant",
        name: "Linux",
        time: 5,
        status: "thinking",
        deviceExecution: {
          taskId: "remote-task",
          deviceId: "linux",
          deviceName: "Linux",
          sessionId: "source-session",
        },
        blocks: [
          { id: "public", type: "text", text: "公开进展" },
          { id: "private", type: "thought", text: "PRIVATE" },
        ],
      },
    ],
  } as unknown as Session;
  const base = {
    deviceId: "linux",
    deviceName: "Linux",
    workspaceId: "remote-project",
    agentId: "codex",
    instruction: "实现兼容",
    status: "uncertain" as const,
    sessionId: "source-session",
  };
  const runs = [
    {
      id: "coord",
      title: "当前",
      created: 3,
      aggregate: false,
      origin: { sessionId: "s", userMessageId: "user", sessionName: "当前", deviceName: "本机" },
      tasks: [
        { ...base, id: "remote-task", execution: { taskId: "parent-task", roleId: "engineer" } },
      ],
    },
    {
      id: "other",
      title: "其他",
      created: 3,
      aggregate: false,
      origin: {
        sessionId: "other",
        userMessageId: "other-user",
        sessionName: "其他",
        deviceName: "其他",
      },
      tasks: [{ ...base, id: "PRIVATE-OTHER" }],
    },
  ];
  const result = collaborationSnapshot(session, [], [], { deviceRuns: runs });
  expect(result?.run?.tasks[0].id).toBe("remote-task");
  expect(result?.attempts[0].taskId).toBe("remote-task");
  expect(result?.messages[0].taskId).toBe("remote-task");
  expect(result?.actionRequests[0].kind).toBe("reconcile");
  expect(result?.devices[0].status).toBe("unknown");
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  expect(result?.attempts[0].baseRevision).toBeUndefined();
});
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
  expect(result?.roles[0]).toEqual({ id: "r", name: "成员", color: "#aaa", manageable: true });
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
