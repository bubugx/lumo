import { beforeEach, expect, test, vi } from "vitest";
import type { Hub } from "../src/lib/hub-types";
const mock = vi.hoisted(() => ({ call: vi.fn(), sync: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mock.call }));
vi.mock("../src/lib/plugin-state-sync", () => ({ syncPluginState: mock.sync }));
vi.mock("../src/lib/portable-html", () => ({ portableHTML: vi.fn() }));
import { RemoteDesktopWorkspace } from "../src/lib/remote-desktop-workspace";

const session = {
  id: "remote-session",
  directory: "/remote/project",
  messages: [{ runId: "run", attachments: [{ id: "source" }] }],
} as Hub["sessions"][number];
const hub = { save: vi.fn(async () => {}), workspaces: [] } as unknown as Hub;
beforeEach(() => {
  mock.call.mockReset();
  mock.sync.mockReset();
});

test("workspace requests bind roots, pagination and writes to the owning remote session", async () => {
  const workspace = new RemoteDesktopWorkspace();
  mock.call.mockResolvedValue({ bytes: 10 });
  await workspace.dispatch(hub, session, "read_preview_page", {
    cwd: "/forged",
    sessionId: "local-session",
    path: "src/main.ts",
    offset: 4,
    workspaceOnly: false,
    text: true,
  });
  expect(mock.call).toHaveBeenLastCalledWith("read_preview_page", {
    cwd: "/remote/project",
    path: "src/main.ts",
    offset: 4,
    workspaceOnly: true,
    text: true,
  });
  await workspace.dispatch(hub, session, "read_preview_page", {
    path: "video.mp4",
    maxBytes: 384 * 1024,
  });
  expect(mock.call).toHaveBeenLastCalledWith("read_preview_page", {
    cwd: "/remote/project",
    path: "video.mp4",
    offset: 0,
    workspaceOnly: true,
    text: false,
    maxBytes: 384 * 1024,
  });
  await workspace.dispatch(hub, session, "write_workspace_file", {
    cwd: "/forged",
    sessionId: "local-session",
    path: "src/main.ts",
    content: "saved",
  });
  expect(mock.sync).toHaveBeenCalledWith(hub);
  expect(mock.call).toHaveBeenLastCalledWith("write_workspace_file", {
    cwd: "/remote/project",
    path: "src/main.ts",
    content: "saved",
    sessionId: "remote-session",
  });
});

test("remote dispatch rejects arbitrary native commands, forged attachments/runs and archived writes", async () => {
  const workspace = new RemoteDesktopWorkspace();
  for (const [command, args] of [
    ["run_command", { path: "notes.md" }],
    ["read_preview_page", { path: "notes.md", offset: -1 }],
    ["attachment_page", { attachmentId: "other" }],
    ["task_checkpoint_file", { path: "notes.md", runId: "other" }],
  ] as const)
    await expect(workspace.dispatch(hub, session, command, args)).rejects.toThrow();
  await expect(
    workspace.dispatch(hub, { ...session, archivedAt: 1 }, "write_workspace_file", {
      path: "notes.md",
      content: "saved",
    }),
  ).rejects.toThrow("恢复归档");
  expect(mock.call).not.toHaveBeenCalled();
});

test.each(["fresh", "cachedOnly"])(
  "a remote Git refresh preserves %s in the owning worktree",
  async (mode) => {
    const workspace = new RemoteDesktopWorkspace();
    await workspace.dispatch(hub, session, "git_changes", { cwd: "/unrelated", [mode]: true });
    expect(mock.call).toHaveBeenCalledExactlyOnceWith("git_changes", {
      cwd: "/remote/project",
      [mode]: true,
    });
  },
);

test("original-file reads perform the native workspace boundary check before accessing Git", async () => {
  const workspace = new RemoteDesktopWorkspace();
  mock.call.mockRejectedValueOnce(Error("outside workspace"));
  await expect(
    workspace.dispatch(hub, session, "git_file_original", { path: "../private.md" }),
  ).rejects.toThrow("outside workspace");
  expect(mock.call).toHaveBeenCalledOnce();
  expect(mock.call).toHaveBeenCalledWith(
    "git_file_original",
    expect.objectContaining({ path: "../private.md", workspaceOnly: true }),
  );
  mock.call.mockResolvedValueOnce("original");
  expect(
    await workspace.dispatch(hub, session, "git_file_original", { path: "notes.md" }),
  ).toMatchObject({ data: "original", nextOffset: null });
});

test("revocation during native authorization synchronization prevents a pending file write", async () => {
  const workspace = new RemoteDesktopWorkspace();
  let authorized = true;
  mock.sync.mockImplementationOnce(async () => {
    authorized = false;
  });
  await expect(
    workspace.dispatch(
      hub,
      session,
      "write_workspace_file",
      { path: "notes.md", content: "saved" },
      () => authorized,
    ),
  ).rejects.toThrow("授权已失效");
  expect(mock.call).not.toHaveBeenCalled();
});
