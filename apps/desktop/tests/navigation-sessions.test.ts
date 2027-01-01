import { expect, it } from "vitest";
import { createNavigationSelector } from "../src/lib/navigation-sessions";
import { computerSessionSummaries } from "../src/lib/computer-session-index";
import { searchConversations } from "../src/lib/conversation-search";
import type { Session } from "../src/lib/types";

it("keeps existing Skydive executions out of local navigation, remote indexes and search", async () => {
  const session = {
    id: "normal",
    name: "运行应用",
    status: "completed",
    created: 1,
    messages: [],
  } as Session;
  const hidden = { ...session, id: "older-skydive", skydive: true as const };
  const sessions = [hidden, session];
  expect(createNavigationSelector()({ sessions }).map(({ id }) => id)).toEqual([session.id]);
  expect(computerSessionSummaries(sessions).map(({ id }) => id)).toEqual([session.id]);
  expect(await searchConversations(sessions, "运行应用")).toEqual([session.id]);
});

it("isolates navigation from background tokens but publishes status, activity and title changes", () => {
  const select = createNavigationSelector();
  const session = {
    id: "s",
    name: "task",
    status: "thinking",
    created: 1,
    messages: [
      {
        id: "m",
        role: "assistant",
        runId: "r",
        time: 2,
        blocks: [{ id: "b", type: "text", text: "begin" }],
      },
    ],
  } as Session;
  const initial = select({ sessions: [session] });
  expect(initial[0]).not.toHaveProperty("messages");
  expect(initial[0]).toMatchObject({ activity: 2, started: true, busy: true, approval: false });
  const streamed = {
    ...session,
    messages: [
      { ...session.messages[0], blocks: [{ ...session.messages[0].blocks[0], text: "more" }] },
    ],
  };
  expect(select({ sessions: [streamed] })).toBe(initial);
  const waiting = {
    ...streamed,
    messages: [
      {
        ...streamed.messages[0],
        status: "approval" as const,
        approval: { id: "ask", title: "Continue?" },
      },
    ],
  };
  expect(select({ sessions: [waiting] })[0].approval).toBe(true);
  expect(select({ sessions: [{ ...streamed, status: "completed" }] })).not.toBe(initial);
  expect(select({ sessions: [{ ...streamed, name: "renamed" }] })).not.toBe(initial);
  expect(
    select({
      sessions: [
        {
          ...streamed,
          messages: [...streamed.messages, { ...streamed.messages[0], id: "new", time: 3 }],
        },
      ],
    }),
  ).not.toBe(initial);
  expect(select({ sessions: [] })).toEqual([]);
});

it("uses completion time in both navigation and remote indexes, including earlier transcript turns", () => {
  const select = createNavigationSelector();
  const session = {
    id: "resumed",
    created: 1,
    name: "resumed task",
    status: "completed",
    messages: [
      { id: "earlier-turn", role: "assistant", time: 5, finishedAt: 50, blocks: [] },
      { id: "later-turn", role: "assistant", time: 20, finishedAt: 30, blocks: [] },
    ],
  } as Session;
  expect(select({ sessions: [session] })[0]).toMatchObject({ activity: 50, completedAt: 50 });
  expect(computerSessionSummaries([session])[0]).toMatchObject({ activity: 50, completedAt: 50 });
  expect(select({ sessions: [{ ...session, status: "error" }] })[0].completedAt).toBeUndefined();
  expect(select({ sessions: [{ ...session, status: "thinking" }] })[0].completedAt).toBeUndefined();
});

it("projects fixed and task-bound roles without assigning a role to ordinary mentions", () => {
  const ordinary = {
    id: "ordinary",
    created: 1,
    mode: "single",
    status: "completed",
    roleIds: ["qa"],
    messages: [{ id: "reply", role: "assistant", roleId: "qa", time: 2, blocks: [] }],
  } as Session;
  const select = createNavigationSelector();
  const [chat, fixed, task, delegated] = select({
    sessions: [
      ordinary,
      { ...ordinary, id: "fixed", fixedRoleId: "qa" },
      { ...ordinary, id: "task", inboxId: "inbox" },
      {
        ...ordinary,
        id: "delegated",
        lumoDelegation: {
          kind: "session",
          parentSessionId: "parent",
          sourceRunId: "run",
          roleId: "review",
        },
      },
    ],
  });
  expect(chat.fixedRoleId).toBeUndefined();
  expect(chat.taskRoleId).toBeUndefined();
  expect(fixed.fixedRoleId).toBe("qa");
  expect(task.taskRoleId).toBe("qa");
  expect(delegated.taskRoleId).toBe("review");
});
