import { test, expect } from "vitest";
import { projectGroups } from "@lumo/protocol/project-groups";
test("project groups preserve persisted order while active sessions lead within a project", () => {
  const projects = [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
    { id: "p", name: "Pinned", pinnedAt: 5 },
    { id: "hidden", name: "Hidden", hidden: true },
  ];
  const sessions = [
    { id: "idle-a", workspaceId: "a", created: 9, busy: false },
    { id: "busy-b", workspaceId: "b", created: 1, busy: true },
    { id: "idle-b", workspaceId: "b", created: 10, busy: false },
    { id: "free", workspaceId: "", created: 8, busy: false },
    { id: "hidden-session", workspaceId: "hidden", created: 8, busy: false },
    { id: "unknown-project", workspaceId: "missing", created: 10, busy: true },
  ];
  const { groups, unassigned } = projectGroups(projects, sessions, (s) => s.busy);
  expect(groups.map((g) => g.workspace.id)).toEqual(["p", "a", "b"]);
  expect(groups[2].sessions.map((s) => s.id)).toEqual(["busy-b", "idle-b"]);
  expect(unassigned.map((s) => s.id)).toEqual(["unknown-project", "free", "hidden-session"]);
  expect([...groups.flatMap((g) => g.sessions), ...unassigned].map((s) => s.id).sort()).toEqual(
    sessions.map((s) => s.id).sort(),
  );
  const done = projectGroups(
    projects,
    sessions.map((s) => ({ ...s, busy: false })),
    (s) => s.busy,
  );
  expect(done.groups.map((g) => g.workspace.id)).toEqual(["p", "a", "b"]);
});
