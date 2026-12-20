import { expect, it } from "vitest";
import { initial } from "../src/lib/hub-defaults";
import type { Session } from "../src/lib/types";
import { providerAccountSelection } from "../src/lib/provider-account-selection";

const account = { id: "work", agentId: "codex", name: "工作账号", createdAt: 1 };
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id,
  agentId: "codex",
  profileId: "custom-api-model",
  nativeModel: "old-native-model",
  reasoningEffort: "high",
  mode: "single",
  workspaceId: "project",
  name: id,
  status: "idle",
  nativeIds: { "codex//": "old-thread" },
  messages: [],
  created: 1,
  ...patch,
});
const state = () => ({
  ...initial,
  providerInstances: [account],
  lumoSettings: { agentId: "codex", profileId: "custom-api-model", confirmDispatch: true },
  sessions: [session("chat"), session("manager", { kind: "lumo" })],
});

it("applies an account to ordinary and manager conversations without reusing native thread or model identities", () => {
  const source = state();
  const next = providerAccountSelection(source, "codex", account.id);
  for (const item of next.sessions!) {
    expect(item).toMatchObject({
      providerInstanceId: account.id,
      profileId: "custom-api-model",
      nativeIds: {},
      nativeModel: undefined,
      reasoningEffort: undefined,
    });
  }
  expect(next.lumoSettings).toMatchObject({
    providerInstanceId: account.id,
    profileId: "custom-api-model",
    confirmDispatch: true,
  });
  expect(source.sessions[0].nativeIds).toEqual({ "codex//": "old-thread" });
});

it("leaves other Agents, archived conversations and team configuration untouched", () => {
  const source = state();
  source.sessions = [
    session("other", { agentId: "claude" }),
    session("archived", { archivedAt: 1 }),
    session("team", { mode: "team" }),
  ];
  expect(providerAccountSelection(source, "codex", account.id).sessions).toEqual(source.sessions);
  expect(
    providerAccountSelection(
      { ...source, lumoSettings: { agentId: "claude" } },
      "codex",
      account.id,
    ).lumoSettings,
  ).toBeUndefined();
});

it("rejects a switch atomically while any affected task is running or waiting", () => {
  for (const patch of [
    { status: "thinking" },
    { status: "approval" },
    { workflowInProgress: true },
    { execution: { status: "active" } },
    { execution: { status: "paused" } },
  ]) {
    const source = state();
    source.sessions.push(session("busy", patch as Partial<Session>));
    expect(() => providerAccountSelection(source, "codex", account.id)).toThrow("先结束任务");
    expect(source.sessions[0].providerInstanceId).toBeUndefined();
  }
});

it("can return to the CLI default and refuses missing or foreign accounts", () => {
  const source = state();
  source.sessions = [session("work", { providerInstanceId: account.id })];
  expect(providerAccountSelection(source, "codex").sessions![0]).toMatchObject({
    providerInstanceId: undefined,
    nativeIds: {},
  });
  expect(() => providerAccountSelection(source, "codex", "removed")).toThrow("重新选择账号");
  expect(() => providerAccountSelection(source, "claude", account.id)).toThrow("重新选择账号");
});
