// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CollaborationTeam } from "@lumo/protocol/team-collaboration";
import type { TeamChatDraft } from "@lumo/protocol/team-chat";
import { TeamChat, TeamChatNavigation } from "../src/components/TeamChat";
import { sendTeamChat, TeamComputer } from "../src/lib/computer-teams";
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
  const task = {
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
    stage: "offered" as const,
    revision: 1,
    updatedAt: 1,
    deliveries: [],
    threads: [],
    events: [],
  };
  await act(async () =>
    root.render(
      createElement(TeamChat, {
        team,
        self: "me",
        tasks: [task],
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
