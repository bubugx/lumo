import { emptyCollaboration } from "@lumo/protocol/team-collaboration";
import { expect, test, vi } from "vitest";
import {
  computerTeamSnapshot,
  refreshComputerTeam,
  sendComputerTeamCommand,
} from "../src/lib/computer-teams";
import {
  refreshCollaboration,
  sendTeamCommand,
  teamsWithAccess,
  useTeamCollaboration,
} from "../src/lib/team-collaboration";

const { call, computerRequest } = vi.hoisted(() => ({ call: vi.fn(), computerRequest: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  call,
  desktop: true,
  errorText: String,
  uid: () => "command",
}));
vi.mock("../src/lib/computer-workspace", () => ({
  computerRequest,
  useComputerConnection: vi.fn(),
  useComputerWorkspace: { subscribe: vi.fn() },
}));
vi.mock("../src/lib/devices", () => ({ devices: {} }));

const before = { ...emptyCollaboration(), enabled: true };
const joined = {
  ...before,
  connected: true,
  memberId: "member",
  teams: [
    {
      id: "release",
      name: "Release",
      groups: [],
      types: [],
      members: [{ id: "member", name: "Member", role: "member" as const, updatedAt: 1 }],
    },
  ],
};
const receipt = { result: { teamId: "release" }, state: joined };
const join = { action: "join", code: "invite", memberName: "Member" } as const;

test("a local join publishes the team even when the follow-up read fails", async () => {
  useTeamCollaboration.setState({ snapshot: before, loaded: true });
  const oldRead = Promise.withResolvers<typeof before>();
  call
    .mockReturnValueOnce(oldRead.promise)
    .mockResolvedValueOnce(receipt)
    .mockRejectedValueOnce(new Error("State read unavailable"));

  const fetching = refreshCollaboration();
  await sendTeamCommand(join);
  expect(teamsWithAccess(useTeamCollaboration.getState().snapshot)).toEqual(joined.teams);

  oldRead.resolve(before);
  await fetching;
  expect(teamsWithAccess(useTeamCollaboration.getState().snapshot)).toEqual(joined.teams);
});

test("a paired computer's join supersedes an older read for that computer", async () => {
  const deviceId = "paired";
  const oldRead = Promise.withResolvers<{ value: { snapshot: typeof before; version: string } }>();
  computerRequest.mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce({ value: receipt });

  const fetching = refreshComputerTeam(deviceId);
  await sendComputerTeamCommand(deviceId, { ...join, commandId: "remote-join" });
  expect(teamsWithAccess(computerTeamSnapshot(deviceId))).toEqual(joined.teams);

  oldRead.resolve({ value: { snapshot: before, version: "before" } });
  await fetching;
  expect(teamsWithAccess(computerTeamSnapshot(deviceId))).toEqual(joined.teams);
  expect(teamsWithAccess(computerTeamSnapshot("another-computer"))).toEqual([]);
});
