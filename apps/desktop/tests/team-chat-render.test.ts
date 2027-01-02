// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import type { TeamChatDraft, TeamChatMessage, TeamChatState } from "@lumo/protocol/team-chat";
import { TeamChat, TeamChatNavigation } from "../src/components/TeamChat";
import { TeamChatFile } from "../src/components/TeamChatFile";
import { OpenTeamFilePreview, TeamFilePreview } from "../src/components/TeamFilePreview";
import type { TeamFileSource } from "../src/lib/tool-dock";
import { TeamTaskDetail } from "../src/components/TeamCollaboration";
import { TeamManagementGroups } from "../src/components/TeamManagementGroups";
import { TeamManagementTasks } from "../src/components/TeamManagementTasks";
import { sendTeamChat, TeamComputer } from "../src/lib/computer-teams";
import { useTeamCollaboration } from "../src/lib/team-collaboration";
import { requestTeamWorkspace } from "@lumo/protocol/team-chat";

const { call, computerRequest } = vi.hoisted(() => ({ call: vi.fn(), computerRequest: vi.fn() }));
const { confirmRecall } = vi.hoisted(() => ({ confirmRecall: vi.fn() }));
vi.mock("@lumo/ui", async (load) => ({
  ...(await load<typeof import("@lumo/ui")>()),
  confirmAction: confirmRecall,
}));
vi.mock("../src/lib/devices", () => ({ devices: {} }));
vi.mock("../src/lib/computer-workspace", () => ({
  computerRequest,
  setComputerScope: vi.fn(),
  useComputerWorkspace: Object.assign((select: (state: object) => unknown) => select({}), {
    subscribe: vi.fn(),
  }),
}));
vi.mock("../src/lib/i18n", () => ({
  useLocale: () => "en",
  t: (_zh: string, en: string, ...args: unknown[]) =>
    en.replace(/\{(\d+)\}/g, (match, index) => String(args[index] ?? match)),
}));
vi.mock("../src/lib/bridge", () => ({
  call,
  errorText: (error: Error) => error.message,
  uid: () => "local-message",
}));
vi.mock("../src/components/Companion", () => ({
  Companion: ({ interactive }: { interactive: boolean }) =>
    createElement("div", { role: interactive ? "button" : "img" }),
}));
vi.mock("../src/components/Select", () => ({ Select: () => null, Menu: () => null }));
vi.mock("../src/components/WorkspaceCode", () => ({
  WorkspaceCode: ({ value }: { value: string }) => createElement("pre", null, value),
}));
vi.mock("../src/components/RichEditor", () => ({
  RichEditor: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: string;
    onChange: (text: string, ids: string[]) => void;
  }) =>
    createElement("textarea", {
      "aria-label": label,
      value,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value, []),
    }),
}));

const team: CollaborationTeam = {
  id: "a",
  name: "Delivery",
  groups: [],
  types: [],
  members: [
    { id: "me", name: "Mia", role: "member", updatedAt: 1 },
    { id: "author", name: "Lin", role: "owner", updatedAt: 1 },
  ],
};

const chatTask: CollaborationTask = {
  id: "task-1",
  teamId: "a",
  title: "Review build",
  instruction: "",
  group: "",
  type: "",
  createdBy: "author",
  assigner: "author",
  assignee: "me",
  reviewer: "author",
  stage: "offered",
  revision: 1,
  updatedAt: 1,
  deliveries: [],
  threads: [],
  events: [],
};

let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  call.mockReset();
  computerRequest.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  useTeamCollaboration.setState({ chatRequest: undefined });
  node.remove();
  vi.unstubAllGlobals();
});
function click(label: string) {
  const button = Array.from(node.querySelectorAll("button")).find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  expect(button).toBeDefined();
  return act(async () => button?.click());
}

test("pressing the task group grip leaves opening task details to the task button", async () => {
  const openTask = vi.fn();
  await act(async () =>
    root.render(
      createElement(TeamManagementGroups, {
        team: { ...team, groups: ["Release"] },
        tasks: [chatTask],
        memberId: "me",
        canManage: false,
        busy: false,
        onAdd: vi.fn(),
        onOpenTask: openTask,
      }),
    ),
  );
  const grip = node.querySelector<HTMLElement>(".team-management-category-grip")!;
  grip.setPointerCapture = vi.fn();
  grip.hasPointerCapture = vi.fn(() => true);
  grip.releasePointerCapture = vi.fn();
  await act(async () => {
    for (const [type, clientX] of [
      ["pointerdown", 20],
      ["pointermove", 22],
      ["pointerup", 22],
    ] as const) {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
      grip.dispatchEvent(
        Object.assign(event, { pointerId: 1, isPrimary: true, pointerType: "mouse" }),
      );
    }
    grip.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(openTask).not.toHaveBeenCalled();
  expect(grip.setPointerCapture).toHaveBeenCalledExactlyOnceWith(1);
  expect(grip.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
  await act(async () =>
    node.querySelector<HTMLButtonElement>(".team-management-category-task")!.click(),
  );
  expect(openTask).toHaveBeenCalledExactlyOnceWith(chatTask.id);
});

test("another member’s task shows a lock and its group permission instead of a drag grip", async () => {
  const openTask = vi.fn();
  await act(async () =>
    root.render(
      createElement(TeamManagementGroups, {
        team: { ...team, groups: ["Release"] },
        tasks: [{ ...chatTask, assignee: "author", summaryOnly: true }],
        memberId: "me",
        canManage: false,
        busy: false,
        onAdd: vi.fn(),
        onOpenTask: openTask,
      }),
    ),
  );
  expect(node.querySelector(".team-management-category-grip")).toBeNull();
  const lock = node.querySelector<HTMLElement>(".team-management-category-lock[role=img]")!;
  expect(lock.getAttribute("aria-label")).toBe("The assigner or assignee can change the group");
  await act(async () => lock.click());
  expect(openTask).not.toHaveBeenCalled();
  await act(async () =>
    node.querySelector<HTMLButtonElement>(".team-management-category-task")!.click(),
  );
  expect(openTask).toHaveBeenCalledExactlyOnceWith(chatTask.id);
});

test("unread counts appear on the collapsed group or on the expanded rooms", async () => {
  const select = vi.fn();
  await act(async () =>
    root.render(
      createElement(TeamChatNavigation, {
        teams: [team, { ...team, id: "b", name: "Docs" }],
        active: "a",
        unread: { a: 4, b: 120, unavailable: 6 },
        select,
      }),
    ),
  );
  const group = node.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(group.querySelector(".badge")?.getAttribute("aria-label")).toBe("124 unread");
  expect(node.querySelector("[aria-current=page]")?.parentElement?.hidden).toBe(true);
  await act(async () => group.click());
  expect(group.getAttribute("aria-expanded")).toBe("true");
  expect(group.querySelector(".badge")).toBeNull();
  expect(node.querySelector("[aria-current=page]")?.textContent).toBe("Delivery4");
  const docs = Array.from(node.querySelectorAll("button")).find(
    (button) => button.textContent === "Docs99+",
  );
  expect(docs?.querySelector(".badge")?.textContent).toBe("99+");
  await act(async () => docs?.click());
  expect(select).toHaveBeenCalledWith("b");
  await act(async () => group.click());
  expect(group.querySelector(".badge")?.textContent).toBe("99+");
  expect(node.querySelector("[aria-current=page]")?.parentElement?.hidden).toBe(true);
});

test("team chat shows its welcome and the regular composer after an empty snapshot loads", async () => {
  const history = Promise.withResolvers<TeamChatState>();
  call.mockReturnValue(history.promise);
  await act(async () =>
    root.render(createElement(TeamChat, { team, self: "me", onDraft: vi.fn() })),
  );
  expect(node.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe(
    "Loading team messages",
  );
  expect(node.textContent).not.toContain("No team messages yet");

  await act(async () => history.resolve({ unread: {}, pending: [], messages: [] }));
  expect(node.querySelector('[role="status"]')).toBeNull();
  const welcome = node.querySelector(".team-chat-empty.welcome");
  expect(welcome?.querySelector("h1")?.textContent).toBe("No team messages yet");
  expect(welcome?.querySelector('.welcome-mascot[aria-hidden="true"] [role="img"]')).toBeTruthy();
  expect(welcome?.querySelector(".welcome-description")?.textContent).toContain(
    "Ask @Lumo Assistant to recap chats or create tasks.",
  );
  expect(welcome?.querySelector('button, [role="button"]')).toBeNull();
  expect(node.querySelector(".team-chat .composer-area textarea")).toBeTruthy();
});

test("jumping to an older discussion can page through the intervening chat messages", async () => {
  const message = (seq: number): TeamChatMessage => ({
    id: `message-${seq}`,
    seq,
    text: `Message ${seq}`,
    author: "author",
    at: seq,
    replyTo: null,
    mentions: [],
  });
  const oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.useFakeTimers();
  try {
    let lookups = 0;
    call.mockImplementation(async (command, { after, around } = {}) => {
      if (command === "team_chat_state")
        return { unread: {}, pending: [], messages: [message(4), message(5)], hasOlder: true };
      if (command === "team_chat_history") {
        if (around && ++lookups === 1) return { messages: [], hasOlder: false, hasNewer: false };
        return after === 2
          ? { messages: [message(3), message(4)], hasOlder: true, hasNewer: true }
          : { messages: [message(1), message(2)], hasOlder: false, hasNewer: true };
      }
    });
    await act(async () =>
      root.render(
        createElement(TeamChat, {
          team,
          self: "me",
          onDraft: vi.fn(),
          initialMessageId: "message-1",
        }),
      ),
    );
    const sequences = () =>
      [...node.querySelectorAll(".team-chat-message")].map((item) => item.id.split("-").at(-1));
    expect(sequences()).toEqual(["4", "5"]);
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(sequences()).toEqual(["1", "2"]);
    await click("Load later messages");
    expect(call).toHaveBeenCalledWith("team_chat_history", { teamId: team.id, after: 2 });
    expect(sequences()).toEqual(["1", "2", "3", "4"]);
    const latest = node.querySelector<HTMLButtonElement>(".composer-area > .conversation-bottom")!;
    expect(latest.textContent).toBe("");
    expect(latest.querySelector("svg")).toBeTruthy();
    await click("Scroll to the latest message");
    expect(sequences()).toEqual(["4", "5"]);
    expect(node.querySelector(".conversation-bottom")).toBeNull();
  } finally {
    vi.useRealTimers();
    if (oldScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", oldScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

test("quote jumps to unloaded history, then recall replaces only the sender's original message", async () => {
  const original: TeamChatMessage = {
    id: "old",
    seq: 1,
    text: "Original body",
    author: "me",
    at: 1,
    replyTo: null,
    mentions: [],
  };
  const answer: TeamChatMessage = {
    ...original,
    id: "answer",
    seq: 75,
    author: "author",
    text: "Reply body",
    replyTo: original.id,
  };
  const oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scroll,
  });
  try {
    call.mockImplementation(async (command) => {
      if (command === "team_chat_state") return { unread: {}, pending: [], messages: [answer] };
      if (command === "team_chat_history")
        return { messages: [original, answer], hasOlder: false, hasNewer: false };
    });
    await act(async () =>
      root.render(createElement(TeamChat, { team, self: "me", onDraft: vi.fn() })),
    );
    await click("Quoted message");
    expect(call).toHaveBeenCalledWith("team_chat_history", {
      teamId: team.id,
      around: original.id,
    });
    const row = node.querySelector("#team-chat-message-old");
    expect(document.activeElement).toBe(row);
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(node.querySelector(".conversation-bottom")).toBeNull();
    expect(node.querySelectorAll(".team-chat-message-actions button")).toHaveLength(3);
    confirmRecall.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await click("Recall");
    expect(call).not.toHaveBeenCalledWith("team_chat_recall", expect.anything());
    await click("Recall");
    expect(call).toHaveBeenCalledWith("team_chat_recall", { teamId: team.id, messageId: "old" });
    expect(row?.querySelector(".team-chat-recalled")?.textContent).toBe("Message recalled");
    expect(node.textContent).not.toContain("Original body");
    expect(node.querySelector(".team-chat-quote")?.textContent).toContain("Message recalled");
    expect(node.querySelector("#team-chat-message-answer")?.textContent).toContain("Reply body");
  } finally {
    if (oldScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", oldScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

test("the butler's task references render as ordered cards with current status and assignee", async () => {
  const running = {
    ...chatTask,
    id: "running",
    title: "Check the narrow window",
    stage: "running",
  } as const;
  call.mockImplementation(async (command) =>
    command === "team_chat_state"
      ? {
          messages: [
            {
              id: "summary",
              seq: 1,
              agent: "lumo",
              author: "author",
              at: 1,
              replyTo: null,
              text: "Created two team tasks",
              mentions: [],
              taskRefs: [running.id, "missing", chatTask.id, running.id],
            },
            {
              id: "inline",
              seq: 2,
              author: "author",
              at: 2,
              replyTo: null,
              text: 'Please check [@ id="task:task-1" label="Review build"]',
              mentions: [],
              taskRefs: [chatTask.id],
            },
          ],
          pending: [],
          unread: {},
        }
      : null,
  );
  const render = (stage: CollaborationTask["stage"]) =>
    act(async () =>
      root.render(
        createElement(TeamChat, {
          team,
          self: "me",
          tasks: [chatTask, { ...running, stage }],
          onDraft: vi.fn(),
        }),
      ),
    );
  await render("running");
  const cards = Array.from(
    node.querySelectorAll<HTMLButtonElement>("#team-chat-message-summary .team-chat-task-card"),
  );
  expect(cards.map((card) => card.querySelector("strong")?.textContent)).toEqual([
    running.title,
    chatTask.title,
  ]);
  expect(cards[0].querySelector(".team-chat-task-stage")?.textContent).toBe("In progress");
  expect(cards[0].querySelector(".team-chat-task-assignee > span:last-child")?.textContent).toBe(
    "Mia",
  );
  expect(node.querySelector("#team-chat-message-inline .team-chat-inline-ref")?.textContent).toBe(
    chatTask.title,
  );
  expect(node.querySelector("#team-chat-message-inline .team-chat-task-card")).toBeNull();
  await render("done");
  expect(cards[0].querySelector(".team-chat-task-stage")?.textContent).toBe("Done");
});

test("reopening a task discussion targets its original group message on the same computer", async () => {
  const task: CollaborationTask = {
    ...chatTask,
    stage: "done",
    revision: 4,
    threads: [
      {
        id: "thread",
        title: "Test coverage",
        anchor: "Release",
        blocking: false,
        resolved: true,
        chatMessageId: "topic",
        messages: [],
      },
    ],
  };
  const snapshot = {
    enabled: true,
    connected: true,
    memberId: "me",
    teams: [team],
    tasks: [task],
    bindings: [],
  };
  await act(async () =>
    root.render(
      createElement(
        TeamComputer.Provider,
        { value: "remote" },
        createElement(TeamTaskDetail, { task, snapshot, onTask: vi.fn() }),
      ),
    ),
  );
  await click("Comments & discussion");
  expect(node.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain(
    "Test coverage",
  );
  await click("Open team chat");
  expect(useTeamCollaboration.getState().chatRequest).toEqual({
    deviceId: "remote",
    teamId: team.id,
    messageId: "topic",
  });
});

test("task discussions stay out of comments and appear in the discussions tab", async () => {
  const task: CollaborationTask = {
    ...chatTask,
    comments: [{ id: "comment", author: "author", text: "A task comment", at: 1 }],
    threads: [
      {
        id: "thread",
        title: "Test coverage",
        anchor: "Release",
        blocking: false,
        resolved: false,
        messages: [{ id: "thread-message", author: "author", text: "Discuss this", at: 1 }],
      },
    ],
  };
  const snapshot = {
    enabled: true,
    connected: true,
    memberId: "me",
    teams: [team],
    tasks: [task],
    bindings: [],
  };
  await act(async () =>
    root.render(
      createElement(
        TeamComputer.Provider,
        { value: "remote" },
        createElement(TeamTaskDetail, { task, snapshot, onTask: vi.fn() }),
      ),
    ),
  );

  await click("Comments & discussion");
  const commentsContent = node.querySelector<HTMLElement>(".team-task-comment-content");
  expect(commentsContent?.textContent).toContain("A task comment");
  expect(commentsContent?.textContent).not.toContain("Test coverage");

  await click("Discussions");
  expect(node.querySelector<HTMLElement>(".team-task-comment-content")?.textContent).toContain(
    "Test coverage",
  );
});

test("task discussion details use the chat composer and refresh new replies", async () => {
  vi.useFakeTimers();
  try {
    const task: CollaborationTask = {
      ...chatTask,
      threads: [
        {
          id: "thread",
          title: "Test coverage",
          anchor: "Release",
          blocking: false,
          resolved: false,
          chatMessageId: "topic",
          messages: [],
        },
      ],
    };
    const snapshot = {
      enabled: true,
      connected: true,
      memberId: "me",
      teams: [team],
      tasks: [task],
      bindings: [],
    };
    let replyText = "First reply";
    computerRequest.mockImplementation(async (_device, _method, { operation }) => {
      if (operation === "team_chat_topics")
        return {
          value: {
            messages: [
              {
                ...chatTask,
                id: "reply",
                seq: 1,
                author: "author",
                text: replyText,
                at: 1,
                replyTo: "topic",
                mentions: [],
              },
            ],
            hasOlder: false,
          },
        };
      return { value: null };
    });
    await act(async () =>
      root.render(
        createElement(
          TeamComputer.Provider,
          { value: "remote" },
          createElement(TeamTaskDetail, { task, snapshot, onTask: vi.fn() }),
        ),
      ),
    );
    await click("Comments & discussion");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(node.textContent).toContain("First reply");
    const discussionSummary = node.querySelector<HTMLSummaryElement>(".team-task-thread summary");
    expect(discussionSummary?.querySelector(".team-task-thread-chat")?.textContent).toContain(
      "Open team chat",
    );
    const input = node.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Reply to this discussion"]',
    );
    expect(input).not.toBeNull();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Reply from task details",
    );
    input?.dispatchEvent(new Event("input", { bubbles: true }));
    await click("Post reply");
    expect(computerRequest).toHaveBeenCalledWith("remote", "native_team_workspace", {
      operation: "team_chat_send",
      args: {
        teamId: team.id,
        draft: expect.objectContaining({ replyTo: "topic", text: "Reply from task details" }),
      },
    });
    replyText = "Reply received later";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1800);
    });
    expect(node.textContent).toContain("Reply received later");
  } finally {
    vi.useRealTimers();
  }
});

test.each(["task detail", "team management"] as const)(
  "an unassigned team member can publish a task topic and open its group message from %s",
  async (surface) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const task: CollaborationTask = {
      ...chatTask,
      assignee: "author",
      stage: surface === "team management" ? "done" : chatTask.stage,
      summaryOnly: true,
    };
    const snapshot = {
      enabled: true,
      connected: true,
      memberId: "me",
      teams: [team],
      tasks: [task],
      bindings: [],
    };
    computerRequest.mockImplementation(async (_device, _method, { operation }) => ({
      value:
        operation === "team_collaboration_command"
          ? {
              result: { teamId: team.id, taskId: task.id, messageId: "new-topic" },
              state: snapshot,
            }
          : { snapshot, version: "1" },
    }));
    await act(async () =>
      root.render(
        createElement(
          TeamComputer.Provider,
          { value: "remote" },
          surface === "task detail"
            ? createElement(TeamTaskDetail, { task, snapshot, onTask: vi.fn() })
            : createElement(TeamManagementTasks, {
                team,
                tasks: [task],
                snapshot,
                onOpen: vi.fn(),
              }),
        ),
      ),
    );
    await click(surface === "task detail" ? "Comments & discussion" : "Group discussions");
    await click("Start discussion");
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[type="checkbox"]')).toBeNull();
    await act(async () =>
      dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    expect(computerRequest).toHaveBeenCalledWith("remote", "native_team_workspace", {
      operation: "team_collaboration_command",
      args: {
        request: expect.objectContaining({
          action: "discuss-in-chat",
          taskId: task.id,
          title: task.title,
          text: "",
          blocking: false,
        }),
      },
    });
    expect(useTeamCollaboration.getState().chatRequest).toEqual({
      deviceId: "remote",
      teamId: team.id,
      messageId: "new-topic",
    });
  },
);

test("related task replies keep the parent draft and use the selected child on its own computer", async () => {
  const child = {
    ...chatTask,
    id: "child",
    parentId: chatTask.id,
    title: "Check tablet",
    comments: [{ id: "question", author: "author", text: "Ready?", at: 2 }],
  };
  const snapshot = {
    enabled: true,
    connected: true,
    memberId: "me",
    teams: [team],
    tasks: [
      chatTask,
      child,
      {
        ...child,
        id: "summary",
        title: "Unassigned to me",
        assignee: "author",
        summaryOnly: true,
        comments: [{ id: "public-comment", author: "author", text: "Team feedback", at: 3 }],
      },
    ],
    bindings: [],
  };
  computerRequest.mockResolvedValue({ value: { version: "1" } });
  await act(async () =>
    root.render(
      createElement(
        TeamComputer.Provider,
        { value: "review-computer" },
        createElement(TeamTaskDetail, { task: chatTask, snapshot, onTask: vi.fn() }),
      ),
    ),
  );
  const comment = () => node.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
  const type = (field: HTMLTextAreaElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await click("Comments & discussion");
  await type(comment()!, "Parent draft");
  await click(child.title);
  expect(comment()?.value).toBe("");
  await click("Reply");
  await type(node.querySelector<HTMLTextAreaElement>(".team-task-inline-reply textarea")!, "Ready");
  await click("Post reply");
  expect(computerRequest).toHaveBeenCalledWith("review-computer", "native_team_workspace", {
    operation: "team_collaboration_command",
    args: {
      request: expect.objectContaining({
        action: "reply-comment",
        taskId: child.id,
        replyTo: "question",
        text: "Ready",
      }),
    },
  });
  await click("Unassigned to me");
  expect(comment()?.value).toBe("");
  expect(node.textContent).toContain("Team feedback");
  expect(node.textContent).not.toContain("Ready?");
  await click(chatTask.title);
  expect(comment()?.value).toBe("Parent draft");
});

test("the file viewer retries a remote group attachment through the originating computer", async () => {
  const text = "<strong>Release notes</strong>";
  computerRequest
    .mockRejectedValueOnce(Error("File unavailable"))
    .mockResolvedValueOnce({ value: btoa(text) });
  await import("../src/components/SourceWorkbench");
  function Group() {
    const [file, setFile] = useState<TeamFileSource>();
    return createElement(
      OpenTeamFilePreview.Provider,
      { value: setFile },
      createElement(
        "main",
        null,
        createElement(
          TeamComputer.Provider,
          { value: "remote-computer" },
          createElement(TeamChatFile, {
            teamId: team.id,
            messageId: "message",
            file: 0,
            info: { name: "release.md", mime: "application/octet-stream", size: text.length },
          }),
        ),
      ),
      file &&
        createElement(TeamFilePreview, { file, visible: true, close: () => setFile(undefined) }),
    );
  }
  await act(async () => root.render(createElement(Group)));
  await click("Preview release.md");
  const preview = node.querySelector('section[aria-label="File preview"]')!;
  expect(node.querySelector("main")?.contains(preview)).toBe(false);
  expect(preview.textContent).toContain("Could not read source");
  await click("Retry");
  expect(computerRequest).toHaveBeenCalledTimes(2);
  expect(computerRequest).toHaveBeenLastCalledWith("remote-computer", "native_team_workspace", {
    operation: "team_chat_file",
    args: { teamId: team.id, messageId: "message", file: 0 },
  });
  expect(call).not.toHaveBeenCalled();
  expect(preview.querySelector("pre")?.textContent).toBe(text);
  expect(preview.querySelector("pre strong")).toBeNull();
  await act(async () =>
    preview.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(preview.isConnected).toBe(false);
});

test("replying from the discussion card uses the group composer and respects topic status", async () => {
  const topic = {
    id: "topic",
    seq: 1,
    author: "author",
    text: "Test coverage",
    at: 1,
    replyTo: null,
    mentions: [],
    discussion: {
      taskId: chatTask.id,
      taskTitle: chatTask.title,
      title: "Test coverage",
      text: "",
    },
  };
  call.mockImplementation(async (command) =>
    command === "team_chat_state" ? { messages: [topic], pending: [], unread: {} } : null,
  );
  const openDetails = vi.fn();
  function Chat({ paused }: { paused: boolean }) {
    const [draft, setDraft] = useState<Omit<TeamChatDraft, "commandId">>();
    return createElement(TeamChat, {
      self: "me",
      team,
      draft,
      onDraft: setDraft,
      openDetails,
      tasks: [
        {
          ...chatTask,
          threads: [
            {
              id: "thread",
              chatMessageId: topic.id,
              title: topic.discussion.title,
              status: paused ? "paused" : "active",
              anchor: "",
              resolved: false,
              blocking: false,
              messages: [],
            },
          ],
        },
      ],
    });
  }
  const render = (paused: boolean) => act(async () => root.render(createElement(Chat, { paused })));
  await render(false);
  await click("Reply to discussion");
  expect(openDetails).not.toHaveBeenCalled();
  expect(node.querySelector(".team-chat-compose-quote")?.textContent).toContain("Test coverage");
  await act(async () => {
    const editor = node.querySelector('textarea[aria-label="Team message"]')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor,
      "Covered on two platforms.",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const send = node.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!;
  await render(true);
  expect(send.disabled).toBe(true);
  expect(node.textContent).toContain("This discussion is not accepting replies");
  await render(false);
  await click("Send message");
  expect(call).toHaveBeenCalledWith("team_chat_send", {
    teamId: team.id,
    draft: expect.objectContaining({ replyTo: "topic", text: "Covered on two platforms." }),
  });
  expect(node.querySelector(".team-chat-compose-quote")).toBeNull();
});

test("team messages use the team profile image or initial and omit the current year", async () => {
  const year = new Date().getFullYear();
  const shared = { text: "Review ready", replyTo: null, mentions: [] };
  call.mockResolvedValue({
    unread: {},
    pending: [],
    messages: [
      {
        ...shared,
        id: "old",
        seq: 1,
        author: "author",
        at: new Date(year - 1, 11, 31, 9, 5).getTime(),
      },
      { ...shared, id: "new", seq: 2, author: "me", at: new Date(year, 0, 1, 9, 5).getTime() },
    ],
  });
  const teamWithAvatar = {
    ...team,
    members: team.members.map((member) =>
      member.id === "author" ? { ...member, avatar: "cGhvdG8=" } : member,
    ),
  };
  await act(async () =>
    root.render(createElement(TeamChat, { team: teamWithAvatar, self: "me", onDraft: vi.fn() })),
  );
  const older = node.querySelector("#team-chat-message-old");
  const incomingAvatar = older?.querySelector(".team-management-avatar img");
  expect(incomingAvatar?.getAttribute("src")).toBe("data:image/jpeg;base64,cGhvdG8=");
  expect(older?.querySelector("time")?.textContent).toContain(String(year - 1));
  const newer = node.querySelector("#team-chat-message-new");
  expect(newer?.querySelector(".team-management-avatar")?.textContent).toBe("M");
  expect(newer?.querySelector("time")?.textContent).not.toContain(String(year));
  expect(newer?.querySelector("time")?.getAttribute("datetime")).toBe(
    new Date(year, 0, 1, 9, 5).toISOString(),
  );
});

test("pending messages indicate confirmation inside the bubble and keep host rejection visible", async () => {
  vi.useFakeTimers();
  try {
    const queued = {
      id: "queued",
      author: "me",
      text: "Queued",
      at: 1000,
      replyTo: null,
      mentions: [],
    };
    const rejected = { ...queued, id: "rejected", error: "Member access changed" };
    const snapshot: TeamChatState = {
      unread: {},
      messages: [],
      pending: [{ ...queued, error: null }, rejected],
    };
    call.mockImplementation(async () => ({ ...snapshot }));
    await act(async () =>
      root.render(createElement(TeamChat, { team, self: "me", onDraft: vi.fn() })),
    );
    const message = node.querySelector("#team-chat-message-queued");
    const status = message?.querySelector('.team-chat-bubble [role="status"]');
    expect(status?.getAttribute("aria-label")).toBe("Waiting for the team host");
    expect(status?.querySelector("svg.spin")).toBeTruthy();
    expect(message?.textContent).not.toContain("Waiting for the team host");
    const failed = node.querySelector("#team-chat-message-rejected");
    expect(failed?.querySelector("[role=alert]")?.textContent).toBe(rejected.error);
    expect(failed?.querySelector("[role=status]")).toBeNull();

    await act(async () => {
      snapshot.messages = [{ ...queued, seq: 1 }];
      snapshot.pending = [rejected];
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(node.querySelector("#team-chat-message-queued")).toBe(message);
    expect(message?.querySelector("[role=status]")).toBeNull();
    expect(message?.querySelector("button")?.textContent).toBe("Reply");
  } finally {
    vi.useRealTimers();
  }
});

test("sending from the one composer retains the source reply and preserves the draft if the Host rejects it", async () => {
  call.mockImplementation(async (command: string) => {
    if (command === "team_chat_state")
      return {
        unread: {},
        pending: [],
        messages: [
          {
            id: "original",
            seq: 3,
            author: "author",
            text: "Review ready",
            at: 1000,
            replyTo: null,
            mentions: [],
          },
        ],
      };
    if (command === "team_chat_send") throw new Error("Access denied");
  });
  function Room() {
    const [draft, setDraft] = useState<Omit<TeamChatDraft, "commandId">>({
      text: "I will review",
      mentions: [],
    });
    return createElement(TeamChat, { team, self: "me", draft, onDraft: setDraft });
  }
  await act(async () => root.render(createElement(Room)));
  expect(node.querySelector(".team-chat-empty")).toBeNull();
  await click("Reply");
  await click("Send message");
  expect(call).toHaveBeenCalledWith("team_chat_send", {
    teamId: "a",
    draft: { commandId: "local-message", text: "I will review", mentions: [], replyTo: "original" },
  });
  expect(node.querySelector('[role="alert"]')?.textContent).toBe("Access denied");
  expect(node.querySelector("textarea")?.value).toBe("I will review");
});

test("room shows its task and member panel and sends a file-only draft", async () => {
  call.mockImplementation(async (command: string) => {
    if (command === "team_chat_state") return { unread: {}, pending: [], messages: [] };
    if (command === "team_chat_reply_settings") return { enabled: false, profileId: "" };
  });
  const draft = { text: "", mentions: [], files: [{ name: "report.txt", data: "eA==" }] };
  await act(async () =>
    root.render(
      createElement(TeamChat, {
        team,
        self: "me",
        tasks: [chatTask],
        details: true,
        draft,
        onDraft: vi.fn(),
      }),
    ),
  );
  const details = node.querySelector("aside");
  expect(details?.textContent).toContain("Review build");
  await click("Members");
  expect(details?.textContent).toContain("Manage members");
  expect(details?.textContent).toContain("Lin");
  await click("Send message");
  expect(call).toHaveBeenCalledWith("team_chat_send", {
    teamId: "a",
    draft: { ...draft, commandId: "local-message" },
  });
});

test("remote chat requests are bound to the specified computer and never fall back to this desktop", async () => {
  computerRequest.mockResolvedValue({ value: { unread: {}, messages: [], pending: [] } });
  await act(async () =>
    root.render(
      createElement(
        TeamComputer.Provider,
        { value: "remote-computer" },
        createElement(TeamChat, { team, self: "me", onDraft: vi.fn() }),
      ),
    ),
  );
  expect(computerRequest).toHaveBeenCalledWith("remote-computer", "native_team_workspace", {
    operation: "team_chat_state",
    args: { teamId: "a" },
  });
  expect(call).not.toHaveBeenCalledWith("team_chat_state", expect.anything());
});

test("failed remote uploads are cleaned up without submitting the message elsewhere", async () => {
  computerRequest.mockImplementation((_device, method) => {
    if (method === "native_upload_begin") return Promise.resolve({ chunkSize: 262144 });
    if (method === "native_upload_chunk") return Promise.reject(Error("disconnected"));
    return Promise.resolve();
  });
  await expect(
    sendTeamChat("remote-computer", "a", {
      commandId: "message",
      text: "Update",
      mentions: [],
      files: [{ name: "note.txt", data: "dGVzdA==" }],
    }),
  ).rejects.toThrow("disconnected");
  expect(computerRequest.mock.calls.map(([device, method]) => [device, method])).toEqual([
    ["remote-computer", "native_upload_begin"],
    ["remote-computer", "native_upload_chunk"],
    ["remote-computer", "native_upload_remove"],
  ]);
  expect(call).not.toHaveBeenCalled();
});

test("joined team response pages decode UTF-8 across a split character and reject the wrong offset", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ name: "团队" }));
  const first = btoa(String.fromCharCode(...bytes.slice(0, 10)));
  const last = btoa(String.fromCharCode(...bytes.slice(10)));
  const request = vi
    .fn()
    .mockResolvedValueOnce({ id: "reply", page: first, next: 10 })
    .mockResolvedValueOnce({ id: "reply", page: last, next: null });
  await expect(requestTeamWorkspace(request, "team_collaboration_state", {})).resolves.toEqual({
    name: "团队",
  });
  expect(request).toHaveBeenLastCalledWith("native_team_workspace", {
    operation: "page",
    args: { id: "reply", offset: 10 },
  });
  request.mockResolvedValueOnce({ id: "reply", page: first, next: 11 });
  await expect(requestTeamWorkspace(request, "team_collaboration_state", {})).rejects.toThrow(
    "分页顺序无效",
  );
});
