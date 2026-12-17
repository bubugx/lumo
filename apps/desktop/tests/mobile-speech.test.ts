import { afterEach, expect, it, vi } from "vitest";
import { MobileSpeechTransport, type SpeechModule } from "../../mobile/speech-transport";
import { SpeechTranscript } from "../../mobile/speech-transcript";
import { VoiceController, type VoiceEvent } from "@lumo/protocol/voice-input";

function setup(
  mode: "cumulative" | "segments" = "segments",
  onEvent?: (event: VoiceEvent) => void,
) {
  const listeners = new Map<string, Set<(event: any) => void>>();
  const emit = (name: string, event: unknown = {}) =>
    [...(listeners.get(name) || [])].forEach((fn) => fn(event));
  const module: SpeechModule = {
    isRecognitionAvailable: () => true,
    requestPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: true })),
    start: vi.fn(() => emit("start")),
    stop: vi.fn(),
    abort: vi.fn(),
    addListener: (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
      return { remove: () => listeners.get(name)!.delete(fn) };
    },
  };
  const events: VoiceEvent[] = [];
  const transport = new MobileSpeechTransport(
    async () => module,
    mode,
    (event) => {
      events.push(event);
      onEvent?.(event);
    },
  );
  return { module, transport, events, emit, listeners };
}
const result = (text: string, isFinal = false) => ({
  isFinal,
  results: [{ transcript: text, segments: [] }],
});
afterEach(() => vi.useRealTimers());

it.each(["segments", "cumulative"] as const)(
  "accumulates finalized spans and revises only the current span in %s mode",
  (mode) => {
    const transcript = new SpeechTranscript(mode);
    transcript.result(result("第一段", true));
    transcript.result(result("第二"));
    transcript.result(result("第二段", true));
    expect(transcript.text).toBe("第一段 第二段");
    transcript.result(result("确认发送", true));
    expect(transcript.command()).toBe(true);
    expect(transcript.final("run")).toMatchObject({
      text: "第一段 第二段 确认发送",
      confirmed: true,
    });
  },
);
it("recognizes a separate command within cumulative iOS segments only after a pause", () => {
  const transcript = new SpeechTranscript("cumulative");
  transcript.result({
    isFinal: false,
    results: [
      {
        transcript: "运行测试。确认发送",
        segments: [
          { segment: "运行测试", startTimeMillis: 0, endTimeMillis: 1000 },
          { segment: "确认发送", startTimeMillis: 1900, endTimeMillis: 2400 },
        ],
      },
    ],
  });
  expect(transcript.command()).toBe(true);
  transcript.result(result("运行确认发送按钮测试"));
  expect(transcript.command()).toBe(false);
});
it("denies startup without installing callbacks or starting the microphone", async () => {
  const { module, transport, listeners } = setup();
  vi.mocked(module.requestPermissionsAsync).mockResolvedValue({
    granted: false,
    canAskAgain: false,
  });
  await expect(transport.start("a")).rejects.toThrow("系统设置");
  expect(module.start).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
});
it("does not start after cancellation while a permission prompt is pending", async () => {
  const { module, transport, events } = setup();
  let permission!: (value: { granted: boolean; canAskAgain: boolean }) => void;
  vi.mocked(module.requestPermissionsAsync).mockImplementation(
    () => new Promise((resolve) => (permission = resolve)),
  );
  const start = transport.start("a");
  await vi.waitFor(() => expect(permission).toBeTypeOf("function"));
  await transport.stop("a", true);
  permission({ granted: true, canAskAgain: true });
  await start;
  expect(module.start).not.toHaveBeenCalled();
  expect(events).toEqual([]);
});
it("fences late callbacks and a cancelled restart until the old native end arrives", async () => {
  const { module, transport, events, emit } = setup();
  await transport.start("a");
  await transport.stop("a", true);
  const next = transport.start("b");
  await transport.stop("b", true);
  emit("result", result("迟到的旧结果", true));
  emit("end");
  await next;
  expect(module.start).toHaveBeenCalledTimes(1);
  expect(events).toEqual([{ id: "a", kind: "ready" }]);
  await transport.start("c");
  expect(module.start).toHaveBeenCalledTimes(2);
  emit("result", result("新结果", true));
  expect(events.at(-1)).toMatchObject({ id: "c", text: "新结果" });
  await transport.stop("c", true);
  emit("end");
});
it("never sends a pending spoken command after cancellation, then starts a fresh generation", async () => {
  const { transport, emit } = setup("segments", (event) => c.receive(event));
  let draft = "";
  const send = vi.fn(async () => {});
  const c = new VoiceController({
    start: (id) => transport.start(id),
    stop: (id, cancel) => transport.stop(id, cancel),
    read: () => draft,
    write: (_, text) => (draft = text),
    send,
    changed: () => {},
  });
  const target = { workspaceId: "device/session", name: "手机" };
  await c.start(target);
  emit("result", result("运行测试", true));
  emit("result", result("确认发送", true));
  expect(c.state.phase).toBe("processing");
  await c.cancel();
  emit("result", result("确认发送", true));
  emit("end");
  expect(send).not.toHaveBeenCalled();
  expect(draft).toBe("运行测试");
  await c.start(target);
  emit("result", result("整理报告", true));
  emit("end");
  expect(draft).toBe("运行测试\n整理报告");
  expect(send).not.toHaveBeenCalled();
  await c.cancel();
});
