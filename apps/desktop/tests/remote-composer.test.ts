import { expect, it, vi } from "vitest";
import { remoteComposer, remoteMentionIds } from "../src/lib/remote-composer";
import type { Hub } from "../src/lib/hub-types";
import { call } from "../src/lib/bridge";

let hub: Hub;
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => hub } }));
vi.mock("../src/lib/bridge", () => ({ call: vi.fn(async () => []) }));

function fixture() {
  const paths = [
    "C:\\web\\doc.md",
    "D:\\api\\ref.md",
    "C:\\lib\\projects\\a\\local.md",
    "C:\\lib\\common.md",
    "C:\\lib\\projects\\b\\other.md",
    "D:\\api-old\\other.md",
  ];
  return {
    agents: [{ id: "agent", protocol: "test" }],
    reportedCommands: {},
    roles: [],
    detections: [],
    workspaces: [
      {
        id: "a",
        path: "C:\\web",
        homePath: "C:\\lib\\projects\\a",
        roots: [{ path: "C:\\web" }, { path: "D:/api" }],
      },
      { id: "b", homePath: "C:\\lib\\projects\\b", hidden: true },
    ],
    libraryRoot: "C:\\lib",
    scan: vi.fn(async () => {}),
    resources: paths.map((path, i) => ({ id: String(i), name: "doc", path, kind: "knowledge" })),
  } as unknown as Hub;
}
it("scans all mounted directories and limits remote suggestions to the selected project", async () => {
  hub = fixture();
  const { catalog } = await remoteComposer(
    hub,
    { agentId: "agent", workspaceId: "a", directory: "C:\\web\\sub" },
    true,
  );
  expect(hub.scan).toHaveBeenCalledWith(["C:\\lib\\projects\\a", "C:\\web", "D:/api"]);
  expect(call).toHaveBeenCalledWith("agent_commands", { cwd: "C:\\web\\sub", protocol: "test" });
  const ids = ["resource:0", "resource:1", "resource:2", "resource:3"];
  expect(remoteMentionIds(ids, catalog)).toEqual(ids);
  for (const id of ["resource:4", "resource:5"])
    expect(() => remoteMentionIds([id], catalog)).toThrow();
});
it("keeps the explicit directory for sessions without a project", async () => {
  hub = fixture();
  const { catalog } = await remoteComposer(hub, {
    agentId: "agent",
    workspaceId: "",
    directory: "D:/api",
  });
  expect(remoteMentionIds(["resource:1", "resource:3"], catalog)).toHaveLength(2);
  expect(() => remoteMentionIds(["resource:2"], catalog)).toThrow();
});
it("rejects hidden projects before scanning", async () => {
  hub = fixture();
  await expect(remoteComposer(hub, { agentId: "agent", workspaceId: "b" })).rejects.toThrow();
  expect(hub.scan).not.toHaveBeenCalled();
});
