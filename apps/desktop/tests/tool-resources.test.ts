import { expect, it, vi } from "vitest";
import { useTerminals, watchTerminals, type TerminalResource } from "../src/lib/tool-resources";

const mocks = vi.hoisted(() => ({ call: vi.fn(), listen: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mocks.call, desktop: true, errorText: String }));
vi.mock("../src/lib/store", () => ({ useHub: {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

it("refreshes once more when terminal state changes during the initial read", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", { hidden: false });
  const unlisten = vi.fn();
  mocks.listen.mockResolvedValue(unlisten);
  let finish!: (items: TerminalResource[]) => void;
  const resource = {
    id: "shell",
    cwd: "/project",
    title: "Shell",
    sessionId: "s",
    running: false,
    startedAt: 1,
  };
  mocks.call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mocks.call.mockResolvedValue([resource]);
  const stop = watchTerminals();
  let stopped = false;
  try {
    await vi.advanceTimersByTimeAsync(0);
    const receive = mocks.listen.mock.calls[0][1];
    receive();
    receive();
    expect(mocks.call).toHaveBeenCalledTimes(1);
    finish([{ ...resource, running: true }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.call).toHaveBeenCalledTimes(2);
    expect(useTerminals.getState().items).toEqual([resource]);
    await vi.advanceTimersByTimeAsync(29000);
    expect(mocks.call).toHaveBeenCalledTimes(2);
    stop();
    stopped = true;
    await vi.advanceTimersByTimeAsync(30000);
    expect(unlisten).toHaveBeenCalledOnce();
    expect(mocks.call).toHaveBeenCalledTimes(2);
  } finally {
    if (!stopped) stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
