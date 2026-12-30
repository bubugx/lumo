import { expect, it, vi } from "vitest";
import { manageRemoteQueue } from "../src/lib/remote-queue";
import type { Session } from "../src/lib/types";
const session: Session = {
  id: "s",
  name: "会话",
  workspaceId: "w",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  messages: [],
  queuedMessages: [
    {
      id: "q",
      name: "你",
      role: "user",
      time: 1,
      hostQueued: true,
      queueRevision: 2,
      blocks: [{ id: "b", type: "text", text: "实际完整任务内容" }],
    },
  ],
  nativeIds: {},
  status: "thinking",
  created: 1,
};
const actions = () => ({
  read: vi.fn(async (id: string) =>
    id === "q"
      ? {
          entry: {
            message: session.queuedMessages![0],
            messageId: "q",
            sessionId: "s",
            revision: 2,
            status: "queued",
            ordinal: 1,
            createdAt: 1,
            updatedAt: 1,
          },
          contentVersion: "version-1",
        }
      : null,
  ),
  edit: vi.fn(async () => true),
  remove: vi.fn(async () => {}),
  send: vi.fn(async () => {}),
  lease: vi.fn(async () => {}),
});
it("allows mobile queue operations during an active task and returns full editable text", async () => {
  const a = actions();
  const args = { messageId: "q", revision: 2 };
  expect(await manageRemoteQueue(session, { ...args, action: "read" }, a)).toEqual({
    ok: true,
    text: "实际完整任务内容",
    revision: 2,
    contentVersion: "version-1",
  });
  await manageRemoteQueue(
    session,
    { ...args, action: "lease", owner: "mobile:editor", editing: true },
    a,
  );
  expect(a.lease).toHaveBeenCalledWith("q", "mobile:editor", true);
  await manageRemoteQueue(session, { ...args, action: "edit", text: "新内容" }, a);
  expect(a.edit).toHaveBeenCalledWith("q", "新内容", expect.objectContaining({ revision: 2 }));
  await manageRemoteQueue(session, { ...args, action: "send" }, a);
  expect(a.send).toHaveBeenCalledWith("q");
  await manageRemoteQueue(session, { ...args, action: "remove" }, a);
  expect(a.remove).toHaveBeenCalledWith("q");
});
it("opens from the host despite a stale queue projection and saves through preparation without overwriting a changed body", async () => {
  const a = actions();
  const stale = { ...session, queuedMessages: [] };
  const result = await manageRemoteQueue(stale, { action: "read", messageId: "q", revision: 0 }, a);
  expect(result).toEqual({
    ok: true,
    text: "实际完整任务内容",
    revision: 2,
    contentVersion: "version-1",
  });
  const source = (await a.read("q"))!;
  a.read.mockResolvedValue({
    ...source,
    entry: { ...source.entry, revision: 3, preparing: false },
  });
  const edit = {
    action: "edit",
    messageId: "q",
    revision: 2,
    contentVersion: "version-1",
    text: "草稿",
  };
  await manageRemoteQueue(stale, edit, a);
  expect(a.edit).toHaveBeenCalledWith(
    "q",
    "草稿",
    expect.objectContaining({ revision: 2, contentVersion: "version-1" }),
  );
  a.edit.mockClear();
  a.read.mockResolvedValue({ ...source, contentVersion: "version-2" });
  await expect(manageRemoteQueue(stale, edit, a)).rejects.toThrow("任务正文已被更新");
  expect(a.edit).not.toHaveBeenCalled();
  a.read.mockResolvedValue(null);
  await expect(manageRemoteQueue(stale, { action: "read", messageId: "q" }, a)).rejects.toThrow(
    "任务已开始执行或已移除",
  );
});
it("rejects stale revisions, other session tasks, invalid owners and empty edits without attachments", async () => {
  const a = actions();
  for (const args of [
    { action: "send", messageId: "q", revision: 1 },
    { action: "remove", messageId: "other", revision: 2 },
    {
      action: "lease",
      messageId: "q",
      revision: 2,
      owner: "desktop",
      editing: true,
    },
    { action: "edit", messageId: "q", revision: 2, text: "" },
  ])
    await expect(manageRemoteQueue(session, args, a)).rejects.toThrow();
  expect(a.send).not.toHaveBeenCalled();
  expect(a.edit).not.toHaveBeenCalled();
  expect(a.lease).not.toHaveBeenCalled();
});
it("releases a mobile editor after deletion and surfaces rejected writes instead of acknowledging success", async () => {
  const a = actions();
  a.lease.mockRejectedValueOnce(Error("removed"));
  expect(
    await manageRemoteQueue(
      { ...session, queuedMessages: [] },
      {
        messageId: "q",
        action: "lease",
        owner: "mobile:editor",
        editing: false,
      },
      a,
    ),
  ).toEqual({ ok: true });
  a.edit.mockResolvedValueOnce(false);
  await expect(
    manageRemoteQueue(session, { messageId: "q", revision: 2, action: "edit", text: "new" }, a),
  ).rejects.toThrow("尚未保存");
  a.send.mockRejectedValueOnce(Error("native revision changed"));
  await expect(
    manageRemoteQueue(session, { messageId: "q", revision: 2, action: "send" }, a),
  ).rejects.toThrow("native revision changed");
});
