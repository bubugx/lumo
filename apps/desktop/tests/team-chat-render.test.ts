// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import type { TeamChatDraft, TeamChatState } from "@lumo/protocol/team-chat";
import { TeamChat, TeamChatNavigation } from "../src/components/TeamChat";
import { TeamChatFile } from "../src/components/TeamChatFile";
import { TeamTaskDetail } from "../src/components/TeamCollaboration";
import { sendTeamChat, TeamComputer } from "../src/lib/computer-teams";
import { useTeamCollaboration } from "../src/lib/team-collaboration";
import { requestTeamWorkspace } from "@lumo/protocol/team-chat";

const { call, computerRequest } = vi.hoisted(() => ({ call: vi.fn(), computerRequest: vi.fn() }));
vi.mock("../src/lib/devices", () => ({ devices: {} }));
vi.mock("../src/lib/computer-workspace", () => ({
  computerRequest,
  setComputerScope: vi.fn(),
  useComputerWorkspace: { subscribe: vi.fn() },
}));
vi.mock("../src/lib/i18n", () => ({
  useLocale: () => "en",
  t: (_zh: string, en: string) => en,
}));
vi.mock("../src/lib/bridge", () => ({
  call,
  errorText: (error: Error) => error.message,
  uid: () => "local-message",
}));
vi.mock("../src/components/Select", () => ({ Select: () => null }));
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

test("team chat group starts collapsed and exposes the selected team and unread counts", async () => {
  const select = vi.fn();
  await act(async () =>
    root.render(
      createElement(TeamChatNavigation, {
        teams: [team, { ...team, id: "b", name: "Docs" }],
        active: "a",
        unread: { b: 120 },
        select,
      }),
    ),
  );
  const group = node.querySelector("button[aria-expanded]");
  expect(group?.getAttribute("aria-expanded")).toBe("false");
  expect(node.querySelector("[aria-current=page]")?.parentElement?.hidden).toBe(true);
  await act(async () => (group as HTMLButtonElement).click());
  expect(group?.getAttribute("aria-expanded")).toBe("true");
  expect(node.querySelector("[aria-current=page]")?.textContent).toBe("Delivery");
  const docs = Array.from(node.querySelectorAll("button")).find(
    (button) => button.textContent === "Docs99+",
  );
  expect(docs?.querySelector(".badge")?.textContent).toBe("99+");
  await act(async () => docs?.click());
  expect(select).toHaveBeenCalledWith("b");
});

test("team chat shows the first-message action only after an empty snapshot loads", async () => {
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
  expect(node.querySelector(".team-chat-empty h2")?.textContent).toBe("No team messages yet");
  expect(node.querySelector(".team-chat-empty button")?.textContent).toBe(
    "Write the first message",
  );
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
  await click("Open team chat");
  expect(useTeamCollaboration.getState().chatRequest).toEqual({
    deviceId: "remote",
    teamId: team.id,
    messageId: "topic",
  });
});

test("a failed attachment preview can retry and displays text as plain content", async () => {
  const text = "<strong>Release notes</strong>";
  vi.stubGlobal("URL", { createObjectURL: () => "blob:preview", revokeObjectURL: vi.fn() });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  call.mockRejectedValueOnce(Error("File unavailable")).mockResolvedValueOnce(btoa(text));
  await act(async () =>
    root.render(
      createElement(TeamChatFile, {
        teamId: team.id,
        messageId: "message",
        file: 0,
        info: { name: "release.md", mime: "application/octet-stream", size: text.length },
      }),
    ),
  );
  await act(async () => node.querySelector<HTMLButtonElement>(".team-chat-file-trigger")?.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector("[role=alert]")?.textContent).toContain("File unavailable");
  await act(async () => dialog.querySelector<HTMLButtonElement>("[role=alert] button")?.click());
  expect(dialog.querySelector("pre")?.textContent).toBe(text);
  expect(dialog.querySelector("pre strong")).toBeNull();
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
