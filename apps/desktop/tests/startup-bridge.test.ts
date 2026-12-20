import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("../src/lib/desktop-surface", () => ({ isLumoDesktop: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
import { call } from "../src/lib/bridge";
it.each([false, true])(
  "decodes native startup state without losing history or unicode (gzip=%s)",
  async (gzip) => {
    const snapshot = {
      version: 1,
      sessions: [{ id: "中文-👩‍💻", messages: [{ text: "历史正文".repeat(10000), extra: null }] }],
      plugins: [],
      hostEventCursor: 42,
    };
    const json = JSON.stringify(snapshot);
    const bytes = gzip ? Array.from(gzipSync(json)) : new TextEncoder().encode(json).buffer;
    mocks.invoke.mockResolvedValueOnce(bytes);
    expect(await call("load_state")).toEqual(snapshot);
    expect(mocks.invoke).toHaveBeenLastCalledWith("load_state_fast", { gzip: true });
  },
);
it("requests raw native bytes on older WebKit", async () => {
  vi.stubGlobal("DecompressionStream", undefined);
  try {
    mocks.invoke.mockResolvedValueOnce(new TextEncoder().encode("null").buffer);
    expect(await call("load_state")).toBeNull();
    expect(mocks.invoke).toHaveBeenLastCalledWith("load_state_fast", { gzip: false });
  } finally {
    vi.unstubAllGlobals();
  }
});
it("passes the optional preview callback as a Tauri channel", async () => {
  const callbacks = new Map<number, (event: unknown) => void>();
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (event: unknown) => void) => {
        callbacks.set(42, callback);
        return 42;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
    },
  });
  try {
    const onPreview = vi.fn();
    const preview = { id: "session", name: "会话", messages: [], navigation: [] };
    mocks.invoke.mockImplementationOnce((command, args) => {
      expect(command).toBe("load_state_fast");
      expect(JSON.parse(JSON.stringify(args))).toEqual({
        preferredSession: "session",
        preferredWorkspace: "workspace",
        onPreview: "__CHANNEL__:42",
        gzip: true,
      });
      callbacks.get(42)?.({ index: 0, message: preview });
      callbacks.get(42)?.({ index: 1, end: true });
      return Promise.resolve(new TextEncoder().encode("null").buffer);
    });
    expect(
      await call("load_state", {
        preferredSession: "session",
        preferredWorkspace: "workspace",
        onPreview,
      }),
    ).toBeNull();
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(preview);
    expect(callbacks.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("propagates storage failures rather than replacing a failed state with defaults", async () => {
  mocks.invoke.mockRejectedValueOnce(Error("snapshot unavailable"));
  await expect(call("load_state")).rejects.toThrow("snapshot unavailable");
});
