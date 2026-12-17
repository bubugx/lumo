import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  notify: vi.fn(),
  listeners: new Map<string, (event: { payload: string }) => void>(),
}));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call: fixture.call }));
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(async () => {}),
  listen: vi.fn(async (name, callback) => {
    fixture.listeners.set(name, callback);
    return () => fixture.listeners.delete(name);
  }),
}));
vi.mock("@lumo/ui/motion", () => ({ isReducedMotion: () => true }));
vi.mock("../src/lib/store", () => ({
  useHub: {
    subscribe: vi.fn(() => () => {}),
    getState: () => ({
      workspaces: [{ id: "project" }],
      sessions: [{ id: "chat", workspaceId: "project" }],
      activeSession: "chat",
      notify: fixture.notify,
    }),
  },
}));
vi.mock("../src/lib/composer-draft", () => ({
  composerDraftKey: () => "draft",
  readVoiceDraft: () => "已有草稿",
  writeVoiceDraft: vi.fn(),
}));
const target = { sessionId: "chat", workspaceId: "project", name: "会话" };
let controller: Awaited<typeof import("../src/lib/voice")>["voice"];
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  fixture.call.mockReset().mockResolvedValue(undefined);
  fixture.notify.mockReset();
  fixture.listeners.clear();
  vi.mocked(listen).mockClear();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  vi.stubGlobal("localStorage", { getItem: () => null });
});
afterEach(async () => {
  await controller?.cancel();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function load() {
  const module = await import("../src/lib/voice");
  controller = module.voice;
  return module;
}
it("opens and starts listening automatically, preserves the draft, and deduplicates wakeups", async () => {
  const { openVoice, voice } = await load();
  await Promise.all([openVoice(target), openVoice(target)]);
  expect(fixture.call.mock.calls.filter(([name]) => name === "voice_start")).toHaveLength(1);
  expect(voice.state).toMatchObject({ phase: "starting", background: true, text: "已有草稿" });
  voice.receive({ id: voice.state.id, kind: "ready" });
  expect(voice.state.phase).toBe("listening");
  fixture.listeners.get("voice-action")!({ payload: "toggle" });
  expect(voice.state.phase).toBe("processing");
  expect(fixture.call).toHaveBeenCalledWith("voice_stop", { id: voice.state.id, cancel: false });
});
it("does not start the microphone after Escape during native window creation", async () => {
  let finish!: () => void;
  fixture.call.mockImplementation((name) =>
    name === "voice_overlay"
      ? new Promise<void>((resolve) => (finish = resolve))
      : Promise.resolve(),
  );
  const { openVoice, voice, initVoice } = await load();
  await initVoice();
  const opening = openVoice(target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await voice.cancel();
  finish();
  await opening;
  expect(voice.state.phase).toBe("idle");
  expect(fixture.call.mock.calls.some(([name]) => name === "voice_start")).toBe(false);
});
it("retains an editable draft when automatic microphone startup is denied", async () => {
  fixture.call.mockImplementation(async (name) => {
    if (name === "voice_start") throw Error("麦克风未获许可");
  });
  const { openVoice, voice } = await load();
  await openVoice(target);
  expect(voice.state).toMatchObject({ phase: "error", text: "已有草稿", background: true });
  expect(voice.state.error).toContain("麦克风未获许可");
});
it("does not record when opening the native window fails", async () => {
  fixture.call.mockImplementation(async (name) => {
    if (name === "voice_overlay") throw Error("窗口不可用");
  });
  const { openVoice, voice } = await load();
  await openVoice(target);
  expect(voice.state.phase).toBe("idle");
  expect(fixture.call.mock.calls.some(([name]) => name === "voice_start")).toBe(false);
  expect(fixture.notify).toHaveBeenCalledWith("Error: 窗口不可用");
});
it("cleans up partial initialization and retries after a native event transport failure", async () => {
  const unsubscribe = vi.fn();
  vi.mocked(listen)
    .mockResolvedValueOnce(unsubscribe)
    .mockRejectedValueOnce(Error("native events temporarily unavailable"));
  const { initVoice, openVoice, voice } = await load();
  await expect(initVoice()).rejects.toThrow("native events temporarily unavailable");
  expect(unsubscribe).toHaveBeenCalledOnce();
  await initVoice();
  await openVoice(target);
  expect(voice.state.phase).toBe("starting");
  expect(fixture.listeners.has("voice-action")).toBe(true);
  expect(fixture.call.mock.calls.filter(([name]) => name === "voice_start")).toHaveLength(1);
});
