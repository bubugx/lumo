import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Session, Snapshot } from "../src/lib/types";

type Listener = (event: { payload: unknown }) => void;
const mock = vi.hoisted(() => ({
  call: vi.fn(),
  listeners: new Map<string, Set<Listener>>(),
  registering: undefined as undefined | (() => Promise<void>),
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  uid: () => crypto.randomUUID(),
  chooseDirectory: vi.fn(),
  chooseFile: vi.fn(),
  errorText: (error: unknown) => String(error),
  call: mock.call,
}));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: Listener) => {
    const listeners = mock.listeners.get(name) || new Set<Listener>();
    listeners.add(handler);
    mock.listeners.set(name, listeners);
    await mock.registering?.();
    return () => {
      listeners.delete(handler);
    };
  }),
  emit: vi.fn(async () => {}),
}));

const stores: (typeof import("../src/lib/store"))[] = [];
let durable: Snapshot;
function session(id: string): Session {
  return {
    id,
    name: id,
    agentId: "codex",
    profileId: "",
    workspaceId: "",
    mode: "single",
    roleIds: [],
    nativeIds: {},
    messages: [],
    status: "idle",
    created: 1,
  };
}
async function loadStore() {
  vi.resetModules();
  const store = await import("../src/lib/store");
  stores.push(store);
  return store;
}
beforeEach(async () => {
  vi.useFakeTimers();
  mock.listeners.clear();
  mock.registering = undefined;
  const { initial } = await import("../src/lib/hub-defaults");
  durable = {
    ...initial,
    sessions: [session("existing")],
    agents: [],
    roles: [],
    plugins: [],
    resources: [],
    workspaces: [],
    profiles: [],
    activeSession: "existing",
    hostEventCursor: 0,
    petEnabled: false,
  };
  mock.call.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "load_state") return structuredClone(durable);
    if (command === "host_event_replay")
      return { events: [], nextCursor: args?.cursor, snapshotRequired: false, hasMore: false };
    if (command === "host_queue_snapshot") return { entries: [], sessions: [], cursor: 0 };
    if (
      ["host_team_list", "host_execution_list", "detect_agents", "scan_resources"].includes(command)
    )
      return [];
    if (command === "save_state") durable = structuredClone(args?.snapshot as Snapshot);
  });
});
afterEach(async () => {
  for (const store of stores.splice(0)) await store.disposeHub?.();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("a replaced store cannot overwrite the active conversation without any navigation", async () => {
  const previous = await loadStore();
  await previous.useHub.getState().init();
  await previous.useHub.getState().save();
  previous.useHub.getState().update({ sessions: [session("stale-edit")] });
  await previous.disposeHub();

  const current = await loadStore();
  await current.useHub.getState().init();
  current.useHub.getState().update({
    sessions: [session("current"), session("existing")],
    activeSession: "current",
  });
  await current.useHub.getState().save();
  for (const handler of mock.listeners.get("host-record") || [])
    handler({
      payload: {
        sequence: 1,
        commandId: "run",
        sessionId: "existing",
        kind: "command.running",
        data: {},
        at: 2,
      },
    });
  await vi.advanceTimersByTimeAsync(401);
  await expect(previous.useHub.getState().save()).rejects.toThrow();
  previous.useHub.getState().update({ sessions: [] });
  await vi.advanceTimersByTimeAsync(60_000);

  expect(current.useHub.getState().activeSession).toBe("current");
  expect(durable.sessions.map((entry) => entry.id)).toEqual(["current", "existing"]);
  expect(durable.hostEventCursor).toBe(1);
  expect(mock.listeners.get("host-record")?.size).toBe(1);
});

test("a native listener registered after disposal is released and initialization stops", async () => {
  let release!: () => void;
  mock.registering = () => new Promise<void>((resolve) => (release = resolve));
  const previous = await loadStore();
  const initializing = previous.useHub.getState().init();
  const stopped = expect(initializing).rejects.toThrow();
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  await previous.disposeHub();
  release();
  await stopped;
  await vi.advanceTimersByTimeAsync(60_000);

  expect([...mock.listeners.values()].every((listeners) => listeners.size === 0)).toBe(true);
  expect(previous.useHub.getState().ready).toBe(false);
  expect(mock.call.mock.calls.some(([command]) => command === "save_state")).toBe(false);
});
