import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useHub } from "../src/lib/store";
import { manageAgentResource } from "../src/lib/agent-resource-management";
import type { Session } from "../src/lib/types";
const previous = useHub.getState();
const source = {
  id: "source",
  name: "Source",
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  status: "idle",
  messages: [],
  nativeIds: {},
  created: 1,
} as Session;
const run = (method: string, args: Record<string, unknown> = {}) =>
  manageAgentResource(method, args, "source");
beforeEach(() =>
  useHub.setState(
    {
      ...previous,
      sessions: [source],
      activeSession: "source",
      activeWorkspace: "project",
      workspaces: [{ id: "project", path: "/fixture", name: "Project" }],
      save: vi.fn(async () => {}),
    },
    true,
  ),
);
afterEach(() => useHub.setState(previous, true));
test("session CRUD persists without switching the foreground or starting execution", async () => {
  const created = (await run("session_create", { id: "new-session", name: "New" })) as {
    session: object;
    revision: string;
  };
  expect(created.session).toMatchObject({
    id: "new-session",
    name: "New",
    workspaceId: "project",
    status: "idle",
    messageCount: 0,
  });
  expect(useHub.getState().activeSession).toBe("source");
  expect(useHub.getState().sessions[0]).toMatchObject({
    permissionMode: "ask",
    nativeIds: {},
    messages: [],
  });
  await expect(run("session_create", { id: "new-session", name: "New" })).rejects.toThrow("已存在");
  const updated = (await run("session_update", {
    id: "new-session",
    revision: created.revision,
    name: "Renamed",
    archived: true,
  })) as typeof created;
  await expect(
    run("session_delete", { id: "new-session", revision: created.revision }),
  ).rejects.toThrow("已更新");
  expect(await run("session_list", { archived: true })).toMatchObject({
    total: 1,
    items: [{ id: "new-session", name: "Renamed" }],
  });
  const read = (await run("session_get", { id: "new-session" })) as typeof created;
  expect(read.revision).toBe(updated.revision);
  expect(await run("session_delete", { id: "new-session", revision: read.revision })).toEqual({
    deleted: true,
  });
  expect(useHub.getState().sessions).toEqual([source]);
});
test("source, running and task-owned sessions cannot be deleted through the generic tool", async () => {
  const read = (await run("session_get", { id: "source" })) as { revision: string };
  await expect(run("session_delete", { id: "source", revision: read.revision })).rejects.toThrow(
    "来源会话",
  );
  for (const flags of [{ status: "thinking" }, { inboxId: "task" }, { scheduleId: "plan" }]) {
    const target = { ...source, id: "target", ...flags } as Session;
    useHub.getState().update({ sessions: [source, target] });
    const read = (await run("session_get", { id: "target" })) as { revision: string };
    await expect(
      run("session_delete", { id: "target", revision: read.revision }),
    ).rejects.toThrow();
    expect(useHub.getState().sessions).toHaveLength(2);
  }
});
test("failed session writes roll back their own in-memory changes", async () => {
  vi.mocked(useHub.getState().save).mockRejectedValueOnce(Error("disk full"));
  await expect(run("session_create", { id: "failed", name: "Failed" })).rejects.toThrow(
    "disk full",
  );
  expect(useHub.getState().sessions).toEqual([source]);
  const created = (await run("session_create", { id: "target", name: "Target" })) as {
    revision: string;
  };
  vi.mocked(useHub.getState().save).mockRejectedValueOnce(Error("disk full"));
  await expect(run("session_delete", { id: "target", revision: created.revision })).rejects.toThrow(
    "disk full",
  );
  expect(useHub.getState().sessions.some((s) => s.id === "target")).toBe(true);
});
