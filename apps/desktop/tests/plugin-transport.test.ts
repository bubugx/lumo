import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ call: vi.fn(), listen: vi.fn(), stop: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mocks.call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
import { NativePluginTransport } from "../src/lib/plugins/transport";
describe("isolated plugin transport lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.call.mockResolvedValue(undefined);
    mocks.listen.mockResolvedValue(mocks.stop);
  });
  afterEach(() => vi.useRealTimers());
  it("unmount during listener registration never creates an orphan process", async () => {
    let resolve!: (value: () => void) => void;
    mocks.listen.mockReturnValue(new Promise((r) => (resolve = r)));
    const transport = new NativePluginTransport();
    const opening = transport.open("<html/>", vi.fn());
    transport.dispose();
    resolve(mocks.stop);
    await opening;
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.call).not.toHaveBeenCalledWith("plugin_surface_open", expect.anything());
  });
  it("waits for an in-flight create before closing and rejects stale events", async () => {
    let resolve!: () => void;
    mocks.call.mockImplementation((command) =>
      command === "plugin_surface_open" ? new Promise((r) => (resolve = r)) : Promise.resolve(),
    );
    const receive = vi.fn();
    const transport = new NativePluginTransport();
    const opening = transport.open("<html/>", receive);
    await Promise.resolve();
    const callback = mocks.listen.mock.calls[0][1];
    transport.dispose();
    callback({ payload: { id: 1, result: "late" } });
    expect(receive).not.toHaveBeenCalled();
    expect(mocks.call.mock.calls.filter((c) => c[0] === "plugin_surface_close")).toHaveLength(0);
    resolve();
    await opening;
    await Promise.resolve();
    expect(mocks.call).toHaveBeenCalledWith("plugin_surface_close", {
      instance: transport.instance,
    });
  });
  it("coalesces streaming invalidations while delivering replies immediately", async () => {
    const transport = new NativePluginTransport();
    await transport.open("<html/>", vi.fn());
    mocks.call.mockClear();
    for (let i = 0; i < 1000; i++) transport.send({ event: "collaboration.changed" });
    transport.send({ id: 42, result: "done" });
    expect(mocks.call).toHaveBeenCalledOnce();
    expect(mocks.call.mock.calls[0][1].message.id).toBe(42);
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.call).toHaveBeenCalledTimes(2);
    transport.send({ event: "context.changed" });
    transport.dispose();
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.call.mock.calls.filter((c) => c[0] === "plugin_surface_send")).toHaveLength(2);
  });
  it("preserves a scope change when another context event is coalesced", async () => {
    const transport = new NativePluginTransport();
    await transport.open("<html/>", vi.fn());
    transport.send({ event: "context.changed", detail: { scopeChanged: true } });
    transport.send({ event: "context.changed", detail: { scopeChanged: false } });
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.call).toHaveBeenCalledWith("plugin_surface_send", {
      instance: transport.instance,
      message: { event: "context.changed", detail: { scopeChanged: true } },
    });
    transport.dispose();
  });
  it("keeps only the latest layout requested while the native view is opening", async () => {
    let release!: () => void;
    mocks.call.mockImplementation((command) =>
      command === "plugin_surface_open"
        ? new Promise<void>((resolve) => (release = resolve))
        : Promise.resolve(),
    );
    const transport = new NativePluginTransport();
    const opening = transport.open("<html/>", vi.fn());
    await Promise.resolve();
    const hiding = transport.layout({ x: 0, y: 0, width: 0, height: 0 }, false, 1);
    const showing = transport.layout({ x: 20, y: 30, width: 800, height: 600 }, true, 1);
    release();
    await Promise.all([opening, hiding, showing]);
    const layouts = mocks.call.mock.calls.filter((call) => call[0] === "plugin_surface_layout");
    expect(layouts).toHaveLength(1);
    expect(layouts[0][1]).toMatchObject({ visible: true, bounds: { width: 800, height: 600 } });
  });
  it("presents an already open view without waiting for another promise turn", async () => {
    const transport = new NativePluginTransport();
    await transport.open("<html/>", vi.fn());
    mocks.call.mockClear();
    const layout = transport.layout({ x: 0, y: 0, width: 800, height: 600 }, true, 1);
    expect(mocks.call).toHaveBeenCalledWith(
      "plugin_surface_layout",
      expect.objectContaining({ visible: true }),
    );
    await layout;
  });
  it("keeps one native resize in flight and applies the latest release without a queue of stale sizes", async () => {
    const transport = new NativePluginTransport();
    await transport.open("<html/>", vi.fn());
    const releases: (() => void)[] = [];
    mocks.call.mockImplementation((command) =>
      command === "plugin_surface_layout"
        ? new Promise<void>((resolve) => releases.push(resolve))
        : Promise.resolve(),
    );
    mocks.call.mockClear();
    const updates = [transport.layout({ x: 20, y: 30, width: 800, height: 600 }, true, 1, 0, true)];
    for (let width = 801; width <= 1000; width++)
      updates.push(transport.layout({ x: 20, y: 30, width, height: 600 }, true, 1, 0, true));
    updates.push(transport.layout({ x: 20, y: 30, width: 1024, height: 600 }, true, 1));
    expect(mocks.call).toHaveBeenCalledOnce();
    releases.shift()!();
    await Promise.resolve();
    expect(mocks.call).toHaveBeenCalledTimes(2);
    expect(mocks.call.mock.calls[1][1]).toMatchObject({
      bounds: { width: 1024 },
      visible: true,
      zoom: 1,
      passthrough: false,
    });
    releases.shift()!();
    await Promise.all(updates);
    const hiding = transport.layout({ x: 20, y: 30, width: 1024, height: 600 }, false, 1);
    expect(mocks.call).toHaveBeenCalledTimes(3);
    releases.shift()!();
    await hiding;
  });
  it("captures only its own live surface and does not capture after disposal", async () => {
    const transport = new NativePluginTransport();
    await transport.open("<html/>", vi.fn());
    mocks.call.mockImplementation((command) =>
      Promise.resolve(
        command === "plugin_surface_snapshot" ? "data:image/png;base64,cGl4ZWxz" : undefined,
      ),
    );
    expect(await transport.snapshot()).toBe("data:image/png;base64,cGl4ZWxz");
    expect(mocks.call).toHaveBeenCalledWith("plugin_surface_snapshot", {
      instance: transport.instance,
    });
    await transport.snapshot(true);
    expect(mocks.call).toHaveBeenLastCalledWith("plugin_surface_snapshot", {
      instance: transport.instance,
      mirror: true,
    });
    transport.dispose();
    mocks.call.mockClear();
    expect(await transport.snapshot()).toBeNull();
    expect(mocks.call).not.toHaveBeenCalledWith("plugin_surface_snapshot", expect.anything());
  });
  it("parks at the fitted mirror viewport and requests a card-width snapshot", async () => {
    const transport = new NativePluginTransport();
    await transport.open("<html/>", vi.fn());
    const bounds = { x: 0, y: 0, width: 730, height: 341 };
    await transport.parkMirror(bounds);
    expect(mocks.call).toHaveBeenLastCalledWith("plugin_surface_layout", {
      instance: transport.instance,
      bounds,
      visible: false,
      zoom: 1,
      radius: 0,
      passthrough: false,
      mirror: true,
    });
    await transport.snapshot(true, 274);
    expect(mocks.call).toHaveBeenLastCalledWith("plugin_surface_snapshot", {
      instance: transport.instance,
      mirror: true,
      snapshotWidth: 274,
    });
  });
});
