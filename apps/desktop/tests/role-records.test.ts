import { describe, expect, it } from "vitest";
import {
  acceptRoleMemory,
  emptyRoleRecords,
  proposeAcceptedRoleMemories,
  proposeRoleMemory,
  reviseRoleMemoryProposal,
  roleForConversation,
  roleWorkRecords,
  selectRoleMemoryContext,
  withdrawRoleMemory,
  type RoleMemoryScope,
} from "../src/lib/role-records";
import type { Session } from "../src/lib/types";

const scope: RoleMemoryScope = { kind: "project", workspaceId: "project-a" };
const source = { sessionId: "session", title: "已验证的接口约定", createdAt: 1 };
function propose(content = "接口请求应携带 requestId", projectScope = scope) {
  return proposeRoleMemory(
    emptyRoleRecords(),
    { roleId: "engineer", content, scope: projectScope, source },
    1,
  );
}
function acceptedSession(): Session {
  return {
    id: "session",
    workspaceId: "project-a",
    created: 1,
    messages: [],
    teamRun: {
      id: "run",
      status: "complete",
      review: { verdict: "pass", snapshot: "v1", evidence: ["checked"] },
      tasks: [{ id: "task", roleId: "engineer", title: "接口约定", status: "completed" }],
      governance: {
        artifacts: [
          {
            taskId: "task",
            roleId: "engineer",
            title: "接口约定",
            summary: "所有接口请求需携带 requestId。",
            path: "api.md",
          },
        ],
      },
    },
  } as unknown as Session;
}

describe("role memory provenance and input boundaries", () => {
  it("never recalls proposals, unrelated roles, other project facts or withdrawn records", () => {
    const proposal = propose();
    const input = { roleId: "engineer", workspaceId: "project-a", query: "接口" };
    expect(selectRoleMemoryContext(proposal, input).text).toBe("");
    const active = acceptRoleMemory(proposal, proposal.memories[0].id, 2);
    expect(selectRoleMemoryContext(active, input).sources).toHaveLength(1);
    expect(selectRoleMemoryContext(active, { ...input, workspaceId: "project-b" }).text).toBe("");
    expect(selectRoleMemoryContext(active, { ...input, roleId: "reviewer" }).text).toBe("");
    const withdrawn = withdrawRoleMemory(active, active.memories[0].id, 3);
    expect(selectRoleMemoryContext(withdrawn, input).text).toBe("");
    expect(withdrawn.memories[0].source).toEqual(source);
  });

  it("keeps old accepted content until a revision is accepted and rejects stale replacement", () => {
    const first = propose();
    const active = acceptRoleMemory(first, first.memories[0].id, 2);
    const revised = proposeRoleMemory(
      active,
      {
        roleId: "engineer",
        scope,
        source,
        content: "接口统一使用 traceId",
        replacesId: active.memories[0].id,
      },
      3,
    );
    expect(revised.memories.map((record) => record.state)).toEqual(["active", "proposed"]);
    const accepted = acceptRoleMemory(revised, revised.memories[1].id, 4);
    expect(accepted.memories.map((record) => [record.version, record.state])).toEqual([
      [1, "superseded"],
      [2, "active"],
    ]);
    const recalled = selectRoleMemoryContext(accepted, {
      roleId: "engineer",
      workspaceId: "project-a",
      query: "接口",
    });
    expect(recalled.text).toContain("traceId");
    expect(recalled.text).not.toContain("requestId");
    const stale = withdrawRoleMemory(revised, revised.memories[0].id, 4);
    expect(() => acceptRoleMemory(stale, revised.memories[1].id, 5)).toThrow("待替代资料已变化");
  });

  it("deduplicates normalized content and preserves explicit rejection through repeated completed events", () => {
    const first = propose(" API 约定 ");
    expect(
      proposeRoleMemory(first, { roleId: "engineer", scope, source, content: "api   约定" }),
    ).toBe(first);
    const session = acceptedSession();
    const generated = proposeAcceptedRoleMemories(
      emptyRoleRecords(),
      [session],
      [{ id: "engineer" }],
    );
    expect(generated.memories).toHaveLength(1);
    expect(generated.memories[0].state).toBe("proposed");
    const rejected = withdrawRoleMemory(generated, generated.memories[0].id);
    expect(proposeAcceptedRoleMemories(rejected, [session], [{ id: "engineer" }])).toBe(rejected);
  });

  it("requires successful independent review with evidence and all declared requirements checked", () => {
    const complete = acceptedSession();
    const variants = [
      { ...complete, teamRun: { ...complete.teamRun!, status: "active" as const } },
      {
        ...complete,
        teamRun: {
          ...complete.teamRun!,
          review: { ...complete.teamRun!.review!, verdict: "changes_requested" },
        },
      },
      {
        ...complete,
        teamRun: { ...complete.teamRun!, review: { ...complete.teamRun!.review!, evidence: [] } },
      },
      {
        ...complete,
        teamRun: {
          ...complete.teamRun!,
          requirements: [{ id: "r1", description: "verify", taskIds: ["task"] }],
        },
      },
    ];
    for (const session of variants)
      expect(
        proposeAcceptedRoleMemories(emptyRoleRecords(), [session], [{ id: "engineer" }]).memories,
      ).toEqual([]);
    expect(
      proposeAcceptedRoleMemories(emptyRoleRecords(), [complete], [{ id: "engineer" }], "project-b")
        .memories,
    ).toEqual([]);
  });

  it("keeps a bounded context with versioned provenance and permits explicit global scope", () => {
    const proposal = propose("接口文档使用中文说明", { kind: "global" });
    const edited = reviseRoleMemoryProposal(
      proposal,
      proposal.memories[0].id,
      "接口文档使用中文，并保留字段英文名",
      2,
    );
    expect(edited.memories[0].editedByUser).toBe(true);
    expect(
      selectRoleMemoryContext(edited, {
        roleId: "engineer",
        workspaceId: "project-b",
        query: "接口文档",
      }).text,
    ).toBe("");
    const active = acceptRoleMemory(edited, edited.memories[0].id, 3);
    const normal = selectRoleMemoryContext(active, {
      roleId: "engineer",
      workspaceId: "project-b",
      query: "接口文档",
      budget: 240,
    });
    expect(normal.usedChars).toBeLessThanOrEqual(240);
    expect(normal.sources[0]).toEqual({ memoryId: active.memories[0].id, version: 1, source });
    const small = selectRoleMemoryContext(active, {
      roleId: "engineer",
      workspaceId: "project-b",
      query: "接口",
      budget: 12,
    });
    expect(small).toMatchObject({ text: "", usedChars: 0, truncated: true });
    expect(
      selectRoleMemoryContext(active, {
        roleId: "engineer",
        workspaceId: "project-b",
        query: "部署服务器",
      }).sources,
    ).toEqual([]);
  });

  it("binds the role conversation to both session and real project identity", () => {
    const state = {
      ...emptyRoleRecords(),
      conversations: [
        { roleId: "engineer", sessionId: "session", workspaceId: "project-a", createdAt: 1 },
      ],
    };
    expect(roleForConversation(state, "session", "project-a")).toBe("engineer");
    expect(roleForConversation(state, "session", "project-b")).toBeUndefined();
  });

  it("retains task history from original messages when the session has moved to a newer run", () => {
    const session = acceptedSession();
    session.teamRun!.tasks[0].messageId = "current-output";
    session.messages = [
      {
        id: "old-attempt",
        role: "assistant",
        roleId: "engineer",
        teamRunId: "old-run",
        teamTaskId: "task",
        teamTaskTitle: "上一轮接口审阅",
        status: "cancelled",
        time: 2,
        name: "工程师",
        blocks: [],
      },
      {
        id: "old-output",
        role: "assistant",
        roleId: "engineer",
        teamRunId: "old-run",
        teamTaskId: "task",
        teamTaskTitle: "上一轮接口审阅",
        status: "completed",
        time: 5,
        name: "工程师",
        blocks: [],
      },
      {
        id: "current-output",
        role: "assistant",
        roleId: "engineer",
        teamRunId: "run",
        teamTaskId: "task",
        status: "completed",
        time: 7,
        name: "工程师",
        blocks: [],
      },
    ];
    const records = roleWorkRecords([session], "engineer", "project-a");
    expect(records.map((record) => [record.title, record.reviewed, record.messageId])).toEqual([
      ["接口约定", true, "current-output"],
      ["上一轮接口审阅", false, "old-output"],
    ]);
    session.teamRun!.tasks[0].messageId = "old-output";
    expect(
      roleWorkRecords([session], "engineer", "project-a").find(
        (record) => record.id === "session:run:task",
      )?.messageId,
    ).toBeUndefined();
    expect(
      roleWorkRecords([{ ...session, archivedAt: 8 }], "engineer", "project-a").map(
        (record) => record.messageId,
      ),
    ).toEqual([undefined, undefined]);
    expect(roleWorkRecords([session], "engineer", "project-b")).toEqual([]);
  });

  it("cannot bypass the context cap with an invalid numeric budget", () => {
    let state = emptyRoleRecords();
    for (let i = 0; i < 6; i++) {
      state = proposeRoleMemory(state, {
        roleId: "engineer",
        scope,
        source,
        content: `${i} 接口 ${"详细约定".repeat(150)}`,
      });
      state = acceptRoleMemory(state, state.memories.at(-1)!.id);
    }
    const context = selectRoleMemoryContext(state, {
      roleId: "engineer",
      workspaceId: "project-a",
      query: "接口",
      budget: Number.NaN,
    });
    expect(context.usedChars).toBeLessThanOrEqual(2400);
    expect(context.truncated).toBe(true);
  });
});
