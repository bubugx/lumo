import { beforeEach, expect, test, vi } from "vitest";
import type { MobileSession } from "@lumo/protocol/remote-types";
const mock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../src/lib/computer-workspace", () => ({
  computerRequest: mock.request,
  useComputerWorkspace: vi.fn(),
  useComputerConnection: vi.fn(),
  openComputerSession: vi.fn(),
}));
vi.mock("../src/lib/computer-conversation", () => ({ refreshComputerConversation: vi.fn() }));
vi.mock("../src/lib/devices", () => ({ devices: { updateSnapshotFor: vi.fn() } }));
import {
  computerSessionView,
  readComputerBlock,
  readComputerFile,
} from "../src/lib/computer-session-source";

beforeEach(() => mock.request.mockReset());

test("desktop messages preserve tool order, metadata and attachment identity across computers", () => {
  const original = {
    id: "same-session",
    status: "idle",
    agentId: "codex",
    created: 1,
    mode: "single",
    workspaceId: "project",
    name: "Remote",
    messages: [
      {
        id: "same-message",
        role: "assistant",
        name: "Codex",
        time: 1,
        status: "completed",
        finishedAt: 5,
        blocks: [
          { id: "read", type: "tool", text: "read" },
          { id: "text", type: "text", text: "reply" },
        ],
        attachments: [{ id: "attachment", name: "image.png", size: 30, mime: "image/png" }],
      },
    ],
  } as MobileSession;
  const a = computerSessionView("a", original),
    b = computerSessionView("b", original);
  expect(a.id).not.toBe(b.id);
  expect(a.messages[0].blocks).toEqual(original.messages[0].blocks);
  expect(a.messages[0]).toMatchObject({
    id: "same-message",
    agentId: "codex",
    finishedAt: 5,
    attachments: [{ id: "attachment", path: "" }],
  });
  expect(original.messages[0].attachments![0]).not.toHaveProperty("path");
});

test("text pages remain bound to the captured owner and reject revisions that change mid-read", async () => {
  mock.request
    .mockResolvedValueOnce({ data: "第一段", bytes: 20, revision: "v1", nextOffset: 9 })
    .mockResolvedValueOnce({ data: "第二段", bytes: 20, revision: "v1", nextOffset: null });
  expect(
    await readComputerFile("a", "same-session", "read_preview_file", { path: "notes.md" }),
  ).toBe("第一段第二段");
  expect(
    mock.request.mock.calls.map(([device, method, args]) => [
      device,
      method,
      args.sessionId,
      args.args.offset,
    ]),
  ).toEqual([
    ["a", "desktop_workspace", "same-session", 0],
    ["a", "desktop_workspace", "same-session", 9],
  ]);
  mock.request
    .mockResolvedValueOnce({ data: "before", bytes: 20, revision: "v1", nextOffset: 6 })
    .mockResolvedValueOnce({ data: "after", bytes: 20, revision: "v2", nextOffset: null });
  await expect(
    readComputerFile("b", "same-session", "read_preview_file", { path: "notes.md" }),
  ).rejects.toThrow("文件已变化");
});

test("binary pages decode independently and report transfer and connection failures", async () => {
  mock.request
    .mockResolvedValueOnce({ data: "YQ==", bytes: 2, revision: "1", nextOffset: 1 })
    .mockResolvedValueOnce({ data: "Yg==", bytes: 2, revision: "1", nextOffset: null });
  expect(await readComputerFile("a", "s", "read_preview_asset", { path: "image.png" })).toEqual({
    data: "YWI=",
  });
  mock.request.mockResolvedValueOnce({ data: "x", bytes: 20, nextOffset: 0 });
  await expect(
    readComputerFile("a", "s", "read_preview_file", { path: "notes.md" }),
  ).rejects.toThrow("传输未完成");
  mock.request.mockRejectedValueOnce(Error("offline"));
  await expect(
    readComputerFile("a", "s", "write_workspace_file", { path: "notes.md", content: "x" }),
  ).rejects.toThrow("offline");
  expect(mock.request.mock.lastCall).toEqual([
    "a",
    "desktop_workspace",
    { sessionId: "s", command: "write_workspace_file", args: { path: "notes.md", content: "x" } },
  ]);
});

test("expanded execution records keep their revision and reject non-advancing pages", async () => {
  const block = { id: "tool", type: "tool" as const, text: "excerpt", textSource: "remote-hash" };
  mock.request
    .mockResolvedValueOnce({ text: "first", revision: "1", nextOffset: 5 })
    .mockResolvedValueOnce({ text: "last", revision: "1", nextOffset: null });
  expect(await readComputerBlock("a", "s", "m", block)).toMatchObject({
    text: "firstlast",
    textSource: undefined,
  });
  expect(mock.request.mock.calls[1][2]).toMatchObject({
    revision: "1",
    offset: 5,
    blockId: "tool",
    messageId: "m",
  });
  mock.request.mockResolvedValueOnce({ text: "changed", revision: "2", nextOffset: 0 });
  await expect(readComputerBlock("a", "s", "m", block)).rejects.toThrow("传输未完成");
});
