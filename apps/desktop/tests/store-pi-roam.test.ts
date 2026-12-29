import { expect, it, vi } from "vitest";
import { initial } from "../src/lib/hub-defaults";

const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: mocks.call,
  errorText: String,
  uid: () => crypto.randomUUID(),
}));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
import { useHub } from "../src/lib/store";

it("adds Pi Roam to older saved catalogs while preserving a customized Pi ACP connection", async () => {
  const pi = {
    ...initial.agents.find((a) => a.id === "pi")!,
    name: "My Pi ACP",
    command: "/custom/pi-acp",
    args: ["--custom"],
  };
  mocks.call.mockImplementation(async (command, args) =>
    command === "load_state"
      ? { ...initial, agents: [pi], hostEventCursor: 0 }
      : command === "host_event_replay"
        ? { events: [], nextCursor: args.cursor, snapshotRequired: false, hasMore: false }
        : command === "detect_agents" || command === "scan_resources"
          ? []
          : "",
  );
  await useHub.getState().init();
  expect(useHub.getState().agents.find((a) => a.id === "pi")).toEqual(pi);
  expect(useHub.getState().agents.find((a) => a.id === "pi-roam")).toMatchObject({
    name: "Pi Roam",
    command: "pi-roam",
    args: [],
  });
  expect(useHub.getState().agents.filter((a) => a.id === "pi-roam")).toHaveLength(1);
});
