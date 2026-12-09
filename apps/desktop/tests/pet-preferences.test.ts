import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  call: vi.fn(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  saved: null as any,
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: mock.call,
  uid: () => crypto.randomUUID(),
  errorText: String,
  chooseDirectory: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (name: string, handler: (event: { payload: unknown }) => void) => {
      mock.handlers.set(name, handler);
      return () => mock.handlers.delete(name);
    },
  ),
  emit: vi.fn(async () => {}),
}));
import { useHub } from "../src/lib/store";
const initial = useHub.getState();
beforeEach(() => {
  vi.clearAllMocks();
  mock.handlers.clear();
  useHub.setState(initial);
  mock.saved = null;
  mock.call.mockImplementation(async (command: string, args?: any) => {
    if (command === "save_state") mock.saved = structuredClone(args.snapshot);
    if (command === "load_state") return structuredClone(mock.saved);
    if (command === "host_event_replay")
      return { events: [], nextCursor: args.cursor, snapshotRequired: false, hasMore: false };
    if (command === "detect_agents") return [];
    if (command === "scan_resources") return { resources: [], libraryRoot: "" };
  });
});

it("hiding is saved immediately and does not reopen the pet after restarting", async () => {
  useHub.setState({ petEnabled: true });
  await useHub.getState().setPetEnabled(false);
  expect(mock.call).toHaveBeenCalledWith("hide_pet");
  expect(mock.saved.petEnabled).toBe(false);
  // Simulate a previously visible process before loading the persisted choice.
  useHub.setState({ petEnabled: true });
  mock.call.mockClear();
  await useHub.getState().init();
  expect(useHub.getState().petEnabled).toBe(false);
  expect(mock.call.mock.calls.some(([name]) => name === "show_pet")).toBe(
    false,
  );
});

it("explicitly showing is persisted and restored on restart", async () => {
  await useHub.getState().setPetEnabled(true);
  expect(mock.saved.petEnabled).toBe(true);
  useHub.setState({ petEnabled: false });
  mock.call.mockClear();
  await useHub.getState().init();
  expect(useHub.getState().petEnabled).toBe(true);
  expect(mock.call).toHaveBeenCalledWith("show_pet");
});

it("the pet close button and native menu synchronize the settings state", async () => {
  await useHub.getState().init();
  const visibility = mock.handlers.get("pet-visibility-changed")!;
  visibility({ payload: true });
  expect(useHub.getState().petEnabled).toBe(true);
  visibility({ payload: false });
  expect(useHub.getState().petEnabled).toBe(false);
});

it("a failed native toggle keeps the previous visibility preference", async () => {
  useHub.setState({ petEnabled: true });
  mock.call.mockRejectedValue(new Error("Cannot persist preference"));
  await useHub.getState().setPetEnabled(false);
  expect(useHub.getState().petEnabled).toBe(true);
  expect(mock.saved).toBeNull();
  expect(useHub.getState().notice).toContain("Cannot persist preference");
});
