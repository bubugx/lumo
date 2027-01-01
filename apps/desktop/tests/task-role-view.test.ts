import { expect, test } from "vitest";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { projectQueue, type QueueEntry } from "../src/lib/host-queue";
import { LUMO_MENTION } from "../src/lib/lumo-guide";
import { roleConversationWork } from "../src/lib/task-role-view";
import type { Message, Session } from "../src/lib/types";

function user(id: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    role: "user",
    name: "User",
    blocks: [{ id: "text", type: "text", text: "Check the release" }],
    time: 3,
    directRoleIds: ["reviewer"],
    ...extra,
  };
}

const session: Session = {
  id: "source-chat",
  workspaceId: "project",
  name: "Source chat",
  mode: "single",
  agentId: "codex",
  profileId: "",
  roleIds: [],
  messages: [],
  nativeIds: {},
  status: "idle",
  created: 1,
};

function reply(id: string, request: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    role: "assistant",
    roleId: "reviewer",
    name: "Reviewer",
    blocks: [],
    time: 5,
    runId: `run-${id}`,
    roleExecution: { configurationVersion: 1, userMessageId: request },
    status: "completed",
    ...extra,
  };
}

test("a queued explicit role is visible once before the assistant replies and leaves the queue on promotion", () => {
  const renderer = user("queued");
  const entry: QueueEntry = {
    message: renderer,
    messageId: renderer.id,
    sessionId: session.id,
    status: "queued",
    ordinal: 1,
    revision: 1,
    createdAt: 3,
    updatedAt: 4,
  };
  const [accepted] = projectQueue([{ ...session, queuedMessages: [renderer] }], {
    kind: "queue.enqueued",
    sessionId: session.id,
    data: { entry },
  });
  const staleRenderer = {
    ...accepted,
    queuedMessages: [
      ...accepted.queuedMessages!,
      { ...renderer, directRoleIds: ["obsolete-renderer-selection"] },
    ],
  };
  const queued = roleConversationWork([staleRenderer], []);
  expect(queued).toEqual([
    expect.objectContaining({
      session: staleRenderer,
      roleId: "reviewer",
      title: "Check the release",
      source: "mention",
      queuedMessageId: "queued",
      status: "queued",
      group: "waiting",
    }),
  ]);
  const [promoted] = projectQueue([staleRenderer], {
    kind: "queue.turn",
    sessionId: session.id,
    data: {
      entry: { ...entry, revision: 2, status: "running" },
      message: reply("reply", renderer.id, {
        status: "thinking",
        agentReadyAt: 6,
      }),
    },
  });
  expect(roleConversationWork([{ ...promoted, queuedMessages: [renderer] }], [])).toEqual([
    expect.objectContaining({
      id: queued[0].id,
      title: queued[0].title,
      messageId: "reply",
      status: "running",
      group: "running",
    }),
  ]);
});

test.each(["error", "cancelled"])(
  "a host retry replaces the %s turn in the role list until the new reply starts",
  (status) => {
    const request = user("retry");
    const previous = {
      ...session,
      messages: [
        user("earlier"),
        reply("keep", "earlier"),
        user(request.id, {
          hostQueued: true,
          queueRevision: 3,
          status: status === "error" ? "error" : undefined,
        }),
        reply("old", request.id, { status: status === "error" ? "error" : "cancelled" }),
      ],
    };
    const retry = (revision: number) =>
      projectQueue([previous], {
        kind: "queue.resumed",
        sessionId: session.id,
        data: {
          entry: {
            message: request,
            messageId: request.id,
            sessionId: session.id,
            status: "queued",
            revision,
            ordinal: 1,
          },
        },
      });
    expect(roleConversationWork(retry(3), []).map((row) => row.messageId)).toEqual(["keep", "old"]);
    expect(roleConversationWork(retry(4), [])).toMatchObject([
      { queuedMessageId: request.id, group: "waiting" },
      { messageId: "keep", group: "history" },
    ]);
  },
);

test("separate turns in the same chat survive projection and only the matching formal run is hidden", () => {
  const first = user("first", {
    blocks: [{ id: "b", type: "text", text: "Check the first draft" }],
  });
  const second = user("second", {
    blocks: [{ id: "b", type: "text", text: "Check the revised draft" }],
  });
  const firstReply = reply("first-result", first.id);
  const secondReply = reply("second-result", second.id);
  const interruptedSegment = { ...firstReply, id: "old-segment", segmentClosed: true };
  const source = {
    ...session,
    messages: [first, interruptedSegment, firstReply, second, secondReply],
  };
  expect(roleConversationWork([source], [])).toMatchObject([
    { messageId: "first-result", title: "Check the first draft", group: "history" },
    { messageId: "second-result", title: "Check the revised draft", group: "history" },
  ]);
  const task: TaskInboxItem = {
    id: "task",
    sessionId: source.id,
    runId: secondReply.runId,
    executionLinked: true,
    state: "started",
    source: { kind: "manual", id: "test", name: "test", eventId: "test" },
    management: {
      attempt: 1,
      rulesSnapshot: "",
      role: { id: "reviewer", name: "Reviewer", reason: "explicit", version: 1 },
    },
    title: "Review",
    instruction: "Check the revised draft",
    note: "",
    workspaceId: "project",
    agentId: "codex",
    profileId: "",
    permissionMode: "default",
    parameters: {},
    projectRequired: false,
    requiredParameters: [],
    revision: 1,
    createdAt: 5,
    updatedAt: 6,
  };
  expect(roleConversationWork([source], [task])).toMatchObject([{ messageId: "first-result" }]);
});

test("fixed-role requests are identified even without a mention and each answer can be located", () => {
  const prior = user("prior", { directRoleIds: undefined });
  const outstanding = user("outstanding", { directRoleIds: undefined });
  const source = {
    ...session,
    fixedRoleId: "reviewer",
    queuedMessages: [outstanding],
    messages: [prior, reply("needs-approval", prior.id, { status: "approval" })],
  };
  expect(roleConversationWork([source], [])).toMatchObject([
    { source: "fixed", roleId: "reviewer", queuedMessageId: "outstanding", group: "waiting" },
    { source: "fixed", roleId: "reviewer", messageId: "needs-approval", group: "attention" },
  ]);
});

test("uncommitted writes and concierge or team queue requests do not look like role work", () => {
  const queued: Session = {
    ...session,
    queuedMessages: [
      user("pending", { queuePending: true }),
      user("concierge", { mentionIds: [LUMO_MENTION] }),
      user("team", { teamRequested: true }),
      user("no-role", { directRoleIds: undefined }),
    ],
  };
  expect(
    roleConversationWork(
      [queued, { ...session, kind: "lumo", queuedMessages: [user("lumo")] }],
      [],
    ),
  ).toEqual([]);
  expect(
    roleConversationWork(
      [{ ...session, queuePaused: true, queuedMessages: [user("renderer")] }],
      [],
    ),
  ).toEqual([expect.objectContaining({ status: "queue-paused", group: "waiting" })]);
});
