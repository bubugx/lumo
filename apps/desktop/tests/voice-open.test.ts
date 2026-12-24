import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emitTo, listen } from "@tauri-apps/api/event";

const fixture = vi.hoisted(() => ({
  call: vi.fn(),
  notify: vi.fn(),
  sendLumoMessage: vi.fn(),
  openLumo: vi.fn(),
  diagnostic: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("../src/lib/bridge", () => ({ desktop: true, call: fixture.call }));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: fixture.diagnostic }));
vi.mock("../src/lib/lumo", () => ({
  sendLumoMessage: fixture.sendLumoMessage,
  openLumo: fixture.openLumo,
}));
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
      sessions: [{ id: "chat", workspaceId: "project", messages: [], status: "idle" }],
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
  fixture.sendLumoMessage.mockReset().mockResolvedValue({ sessionId: "concierge" });
  fixture.openLumo.mockReset();
  fixture.diagnostic.mockReset();
  fixture.listeners.clear();
  vi.mocked(listen).mockClear();
  vi.mocked(emitTo).mockClear();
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
it("routes the global shortcut final transcript directly to Lumo once", async () => {
  const { initVoice, voice, registerVoiceComposer } = await load();
  const submitComposer = vi.fn(async () => {});
  registerVoiceComposer(target, submitComposer);
  await initVoice();
  fixture.listeners.get("voice-action")!({ payload: "toggle" });
  await vi.waitFor(() => expect(voice.state.phase).toBe("starting"));
  const id = voice.state.id;
  expect(voice.state).toMatchObject({
    text: "",
    autoSubmit: true,
    target: { name: "Lumo 管家", workspaceId: "" },
  });
  expect(fixture.sendLumoMessage).not.toHaveBeenCalled();
  const receive = (event: Record<string, unknown>) =>
    fixture.listeners.get("voice-event")!({ payload: { id, ...event } });
  receive({ kind: "ready" });
  receive({ kind: "partial", text: "运行测试。" });
  expect(fixture.sendLumoMessage).not.toHaveBeenCalled();
  receive({ kind: "final", text: "运行测试。整理结果。", confirmed: true });
  receive({ kind: "final", text: "运行测试。整理结果。", confirmed: true });
  await vi.waitFor(() => expect(voice.state.phase).toBe("idle"));
  expect(fixture.sendLumoMessage).toHaveBeenCalledExactlyOnceWith("运行测试。整理结果。", id);
  expect(submitComposer).not.toHaveBeenCalled();
  fixture.listeners.get("voice-action")!({ payload: "open-session" });
  expect(fixture.openLumo).toHaveBeenCalledOnce();
});
it("measures microphone startup, finalization and acceptance without logging dictated content", async () => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { initVoice, openVoice, voice } = await load();
    await initVoice();
    await openVoice({ workspaceId: "", name: "Lumo 管家" }, true);
    const id = voice.state.id;
    const receive = (event: Record<string, unknown>) =>
      fixture.listeners.get("voice-event")!({ payload: { id, ...event } });
    now = 40;
    receive({ kind: "ready" });
    receive({ kind: "partial", text: "帮我打开浏览器" });
    now = 1200;
    await voice.stop();
    now = 1550;
    receive({ kind: "final", text: "帮我打开浏览器", confirmed: true });
    now = 1560;
    await Promise.resolve();
    expect(fixture.diagnostic.mock.calls).toEqual([
      ["native_ok", "voice_ready", 40],
      ["native_ok", "voice_finalize", 350],
      ["native_ok", "voice_submit", 10],
    ]);
    receive({ kind: "final", text: "迟到结果", confirmed: true });
    expect(fixture.diagnostic).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
  }
});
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

it("dismisses immediately while microphone cleanup is pending and keeps the next opening visible", async () => {
  const { openVoice, closeVoice, voice } = await load();
  await openVoice(target);
  let release!: () => void;
  fixture.call.mockImplementation((name) =>
    name === "voice_stop" && !release
      ? new Promise<void>((resolve) => (release = resolve))
      : Promise.resolve(),
  );
  const closing = closeVoice();
  expect(voice.state.phase).toBe("idle");
  await vi.advanceTimersByTimeAsync(300);
  expect(fixture.call).toHaveBeenCalledWith("voice_overlay", { visible: false });
  await openVoice(target);
  fixture.call.mockClear();
  release();
  await closing;
  await vi.advanceTimersByTimeAsync(300);
  expect(fixture.call).not.toHaveBeenCalledWith("voice_overlay", { visible: false });
});

it.each([false, true])(
  "dismisses a pending send without canceling it or resurfacing its result (reject=%s)",
  async (reject) => {
    const { openVoice, closeVoice, voice, registerVoiceComposer } = await load();
    let finish!: () => void;
    const submit = vi.fn(
      () =>
        new Promise<void>((resolve, fail) => {
          finish = () => (reject ? fail(Error("提交失败")) : resolve());
        }),
    );
    registerVoiceComposer(target, submit);
    await openVoice(target);
    voice.edit("已有草稿");
    const sending = voice.requestSend();
    expect(voice.state.phase).toBe("sending");
    await closeVoice();
    expect(voice.state.phase).toBe("sending");
    expect(emitTo).toHaveBeenCalledWith(
      "voice",
      "voice-state",
      expect.objectContaining({ phase: "idle" }),
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(fixture.call).toHaveBeenCalledWith("voice_overlay", { visible: false });
    fixture.call.mockClear();
    vi.mocked(emitTo).mockClear();
    finish();
    await sending;
    expect(submit).toHaveBeenCalledOnce();
    expect(
      vi
        .mocked(emitTo)
        .mock.calls.filter(
          ([, event, payload]) =>
            event === "voice-state" && (payload as { phase: string }).phase !== "idle",
        ),
    ).toEqual([]);
    // A later shortcut explicitly reveals the retained failure/draft again.
    if (reject) {
      await openVoice(target);
      expect(voice.state.phase).toBe("starting");
      expect(emitTo).toHaveBeenCalledWith(
        "voice",
        "voice-state",
        expect.objectContaining({ phase: "starting" }),
      );
    }
  },
);
