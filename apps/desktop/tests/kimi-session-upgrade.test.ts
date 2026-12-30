import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHubRuntime } from "../src/lib/hub-runtime";
import { AGENTS, initial } from "../src/lib/hub-defaults";
import { upgradeKimiSessions } from "../src/lib/kimi-session-upgrade";
import type { Session, Snapshot } from "../src/lib/types";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  uid: () => crypto.randomUUID(),
  chooseDirectory: vi.fn(),
  chooseFile: vi.fn(),
  errorText: String,
  call: mock.call,
}));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));

let saved: Snapshot;
const stores: (typeof import("../src/lib/store"))[] = [];
function session(key = "kimi//", thread = "cli-thread"): Session {
  return {
    id: "old",
    name: "旧 CLI 会话",
    agentId: "kimi",
    profileId: "",
    workspaceId: "",
    directory: "/fixture/project",
    mode: "single",
    roleIds: [],
    status: "completed",
    created: 1,
    nativeIds: { [key]: thread },
    messages: [
      {
        id: "answer",
        name: "Kimi",
        role: "assistant",
        agentId: "kimi",
        nativeKey: key,
        status: "completed",
        time: 1,
        blocks: [{ id: "body", type: "text", text: "保留原线程中的回答" }],
      },
      {
        id: "follow-up",
        role: "user",
        name: "用户",
        time: 2,
        blocks: [{ id: "question", type: "text", text: "继续上一轮" }],
      },
    ],
  };
}
async function load() {
  vi.resetModules();
  const store = await import("../src/lib/store");
  stores.push(store);
  await store.useHub.getState().init();
  return store;
}
async function prepare(store: (typeof stores)[number], id = "old") {
  const current = store.useHub.getState().sessions.find((item) => item.id === id)!;
  return createHubRuntime(store.useHub.getState).prepareMember(
    id,
    current.agentId,
    current.profileId,
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  saved = structuredClone({
    ...initial,
    agents: AGENTS.filter((agent) => agent.id !== "kimi-code"),
    roles: [],
    sessions: [session()],
    activeSession: "old",
  });
  mock.call.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "load_state") return saved;
    if (command === "save_state") saved = args?.snapshot as Snapshot;
    if (command === "host_event_replay")
      return { events: [], nextCursor: args?.cursor, snapshotRequired: false, hasMore: false };
    if (command === "host_queue_snapshot") return { entries: [], sessions: [], cursor: 0 };
    if (command === "detect_agents")
      return [
        { id: "kimi", installed: false },
        { id: "kimi-code", installed: true, path: "/fixture/bin/kimi" },
      ];
    if (["host_team_list", "host_execution_list", "scan_resources"].includes(command)) return [];
  });
});
afterEach(async () => {
  for (const store of stores.splice(0)) await store.disposeHub();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  "kimi//",
  "kimi///model:k2/full/knowledge:%5B%22%2Ffixture%2Fproject%2Fdocs%22%5D",
  "/role-history-v1/kimi//",
])(
  "upgrades %s with only Code CLI installed and resumes the same thread after another restart",
  async (key) => {
    saved.sessions = [session(key)];
    if (key.includes("/model:"))
      Object.assign(saved.sessions[0], { nativeModel: "k2", permissionMode: "full" });
    // Use a matching resource scope for the production continuation key.
    if (key.includes("/knowledge:")) {
      saved.sessions[0].contextIds = ["docs"];
      saved.resources = [
        {
          id: "docs",
          name: "docs",
          path: "/fixture/project/docs",
          kind: "knowledge",
          enabled: true,
          content: "",
        },
      ];
    }
    if (key.startsWith("/role-history-v1/"))
      saved.sessions[0].messages.unshift({
        ...session().messages[0],
        id: "review",
        agentId: "codex",
        roleId: "reviewer",
        nativeKey: "codex//reviewer",
      });
    const store = await load();
    const plan = await prepare(store);
    const nextKey = key.replace("kimi/", "kimi-code/");
    expect(store.useHub.getState().sessions[0].agentId).toBe("kimi-code");
    expect(plan.request.agent.id).toBe("kimi-code");
    expect(plan.request.resumeId).toBe("cli-thread");
    expect(plan.message.nativeKey).toBe(nextKey);
    expect(
      store.useHub.getState().sessions[0].messages.find((message) => message.id === "answer"),
    ).toMatchObject({
      agentId: "kimi-code",
      nativeKey: nextKey,
      blocks: [{ text: "保留原线程中的回答" }],
    });
    expect(JSON.parse(JSON.stringify(plan.request)).resumeId).toBe("cli-thread");
    await store.useHub.getState().save();
    await store.disposeHub();
    const restarted = await load();
    expect((await prepare(restarted)).request.resumeId).toBe("cli-thread");
  },
);

it.each([
  { command: "/fixture/old-kimi", args: ["acp"] },
  { command: "kimi", args: ["acp", "--config", "/fixture/custom.json"] },
])("preserves an explicit CLI configuration: %j", async (configuration) => {
  Object.assign(
    saved.agents.find((agent) => agent.id === "kimi")!,
    configuration,
    {
      env: { KIMI_SHARE_DIR: "/fixture/account" },
    },
  );
  const store = await load();
  const { request } = await prepare(store);
  expect(request.agent).toMatchObject({ id: "kimi", ...configuration });
  expect(request.agent.env).toEqual({ KIMI_SHARE_DIR: "/fixture/account" });
  expect(request.resumeId).toBe("cli-thread");
});

it("keeps existing and new desktop chats isolated from legacy Code threads", async () => {
  const desktop = session("kimi//", "kimi-desktop:11111111-1111-4111-8111-111111111111");
  desktop.id = "desktop";
  saved.sessions.push(desktop);
  const store = await load();
  const existing = await prepare(store, "desktop");
  expect(existing.request.agent.id).toBe("kimi");
  expect(existing.request.resumeId).toBe(desktop.nativeIds["kimi//"]);
  store.useHub.setState({ detections: [{ id: "kimi", installed: true }] });
  const created = store.useHub.getState().newSession("single", "", {
    selection: { agentId: "kimi", profileId: "" },
  })!;
  expect(created.agentId).toBe("kimi");
  expect(created.nativeIds).toEqual({});
  store.patchSession(created.id, (item) => ({
    ...item,
    directory: "/fixture/new-chat",
    messages: [session().messages[1]],
  }));
  const fresh = await prepare(store, created.id);
  expect(fresh.request.agent.id).toBe("kimi");
  expect(fresh.request.resumeId).toBeNull();
  expect((await prepare(store)).request.resumeId).toBe("cli-thread");
});

it("also upgrades a recovered host snapshot before preparing a continuation", async () => {
  const recovered = structuredClone(saved);
  saved.sessions = [];
  const store = await load();
  store.restoreHostSnapshot(recovered);
  const { request } = await prepare(store);
  expect(request.agent.id).toBe("kimi-code");
  expect(request.resumeId).toBe("cli-thread");
});

it("upgrades snapshots already saved with the Code entry from #107", async () => {
  saved.agents = structuredClone(AGENTS);
  const store = await load();
  const { request } = await prepare(store);
  expect(request.agent.id).toBe("kimi-code");
  expect(request.resumeId).toBe("cli-thread");
});

it("passes the migrated identity and original thread to native IPC preparation", async () => {
  const store = await load();
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  mock.call.mockRejectedValueOnce(new Error("IPC boundary reached"));
  await expect(prepare(store)).rejects.toThrow("IPC boundary reached");
  const [command, args] = mock.call.mock.calls.find(
    ([command]) => command === "host_prepare_single",
  )!;
  expect(command).toBe("host_prepare_single");
  expect(args.input.agentId).toBe("kimi-code");
  expect(args.input.session.nativeIds).toEqual({ "kimi-code//": "cli-thread" });
  expect(args.input.session.messages[0].nativeKey).toBe("kimi-code//");
});

it("preserves a desktop selection when older CLI model threads coexist", async () => {
  saved.sessions = [session("kimi//", "kimi-desktop:11111111-1111-4111-8111-111111111111")];
  saved.sessions[0].nativeIds["kimi///model:old-model"] = "old-cli-model-thread";
  const store = await load();
  const { request } = await prepare(store);
  expect(request.agent.id).toBe("kimi");
  expect(request.resumeId).toBe("kimi-desktop:11111111-1111-4111-8111-111111111111");
  expect(store.useHub.getState().sessions[0].nativeIds["kimi-code///model:old-model"]).toBe(
    "old-cli-model-thread",
  );
});

it("preserves CLI account environment and unopened history during an idempotent upgrade", () => {
  saved.agents.find((agent) => agent.id === "kimi")!.env = { KIMI_SHARE_DIR: "/fixture/account" };
  const answer = saved.sessions[0].messages[0];
  const blocks = answer.blocks;
  const read = vi.fn(() => blocks);
  Object.defineProperty(answer, "blocks", { configurable: true, enumerable: true, get: read });
  const upgraded = upgradeKimiSessions(saved);
  expect(read).not.toHaveBeenCalled();
  expect(upgraded.agents.find((agent) => agent.id === "kimi-code")!.env).toEqual({
    KIMI_SHARE_DIR: "/fixture/account",
  });
  expect(upgradeKimiSessions(upgraded)).toBe(upgraded);
  expect(read).not.toHaveBeenCalled();
});

it("retains both original threads when the destination key is already occupied", () => {
  saved.sessions[0].nativeIds["kimi-code//"] = "other-cli-thread";
  expect(upgradeKimiSessions(saved).sessions[0].nativeIds).toEqual({
    "kimi//": "cli-thread",
    "kimi-code//": "other-cli-thread",
  });
});

it("keeps a separately configured Code account out of legacy thread migration", () => {
  saved.agents.push({
    ...structuredClone(AGENTS.find((agent) => agent.id === "kimi-code")!),
    command: "/fixture/other-kimi",
  });
  expect(upgradeKimiSessions(saved)).toBe(saved);
  expect(saved.sessions[0].nativeIds).toEqual({ "kimi//": "cli-thread" });
});

it("keeps legacy role bindings with their Code CLI thread", async () => {
  saved.sessions = [session("kimi//reviewer")];
  saved.sessions[0].messages[0].roleId = "reviewer";
  saved.roles = [
    {
      id: "reviewer",
      name: "审查者",
      agentId: "kimi",
      profileId: "",
      identity: "审查",
      color: "#777",
    },
  ];
  const store = await load();
  const role = store.useHub.getState().roles[0];
  expect(role.agentId).toBe("kimi-code");
  const { request } = await createHubRuntime(store.useHub.getState).prepareMember(
    "old",
    role.agentId,
    role.profileId,
    role,
  );
  expect(request.agent.id).toBe("kimi-code");
  expect(request.resumeId).toBe("cli-thread");
});
