import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VoiceController,
  VoiceDraftRange,
  isVoiceSendCommand,
  type VoiceAdapter,
  type VoiceState,
} from "../src/lib/voice-controller";
const target = { sessionId: "a", workspaceId: "project", name: "原始会话" };
function setup(base = "", patch: Partial<VoiceAdapter> = {}) {
  let draft = base;
  const snapshots: VoiceState[] = [];
  const adapter: VoiceAdapter = {
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    read: () => draft,
    write: vi.fn((_, text) => {
      draft = text;
    }),
    send: vi.fn(async () => {}),
    changed: (state) => snapshots.push(state),
    ...patch,
  };
  return {
    c: new VoiceController(adapter),
    adapter,
    snapshots,
    draft: () => draft,
    type: (text: string) => {
      draft = text;
    },
  };
}
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("automatic shortcut submission", () => {
  it("waits through a short pause and submits both sentences once after the final result", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { c, adapter, draft } = setup("另一会话的草稿");
    await c.start(target, true, true);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "partial", text: "先运行测试。" });
    await vi.advanceTimersByTimeAsync(1600);
    c.receive({ id, kind: "level", level: 0.3 });
    await vi.advanceTimersByTimeAsync(600);
    c.receive({ id, kind: "partial", text: "先运行测试。再整理结果。" });
    await vi.advanceTimersByTimeAsync(1900);
    expect(c.state.phase).toBe("listening");
    expect(c.state.text).toBe("先运行测试。再整理结果。");
    await vi.advanceTimersByTimeAsync(100);
    expect(adapter.stop).toHaveBeenCalledExactlyOnceWith(id, false);
    expect(adapter.send).not.toHaveBeenCalled();
    const final = {
      id,
      kind: "final",
      confirmed: true,
      text: "先运行测试。再整理测试结果。",
    };
    c.receive(final);
    c.receive(final);
    expect(adapter.send).toHaveBeenCalledExactlyOnceWith(target, final.text);
    expect(adapter.write).not.toHaveBeenCalled();
    expect(draft()).toBe("另一会话的草稿");
  });

  it("does not send on silence, cancellation or a stale result", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { c, adapter } = setup();
    await c.start(target, true, true);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    await vi.advanceTimersByTimeAsync(2500);
    expect(adapter.stop).not.toHaveBeenCalled();
    c.receive({ id, kind: "partial", text: "准备取消的请求" });
    await c.cancel();
    await vi.advanceTimersByTimeAsync(2500);
    c.receive({ id, kind: "final", confirmed: true, text: "准备取消的请求" });
    expect(adapter.stop).toHaveBeenCalledExactlyOnceWith(id, true);
    expect(adapter.send).not.toHaveBeenCalled();
  });

  it("retains incomplete recognition for a manual retry to the same target", async () => {
    vi.useFakeTimers();
    const { c, adapter } = setup();
    await c.start(target, true, true);
    const id = c.state.id;
    c.receive({ id, kind: "partial", text: "已有转写" });
    c.receive({ id, kind: "final", confirmed: false, text: "" });
    expect(c.state).toMatchObject({ phase: "error", text: "已有转写", autoSubmit: true });
    expect(adapter.send).not.toHaveBeenCalled();
    c.edit("修正后的转写");
    await c.requestSend();
    expect(adapter.send).toHaveBeenCalledExactlyOnceWith(target, "修正后的转写");
  });

  it("submits a non-empty terminal transcript when the recognizer omits confirmation", async () => {
    const { c, adapter } = setup();
    await c.start(target, true, true);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "partial", text: "帮我打开浏览器" });
    c.receive({ id, kind: "final", text: "帮我打开浏览器", confirmed: false });
    await vi.waitFor(() => expect(adapter.send).toHaveBeenCalledOnce());
    expect(adapter.send).toHaveBeenCalledWith(target, "帮我打开浏览器");
  });
});
describe("direct dictation", () => {
  it("streams revisions directly into the existing draft without duplication or an extra confirmation", async () => {
    const { c, draft, adapter } = setup("原草稿");
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "partial", text: "检查" });
    expect(draft()).toBe("原草稿\n检查");
    c.receive({ id, kind: "partial", text: "检查项目" });
    expect(draft()).toBe("原草稿\n检查项目");
    await c.stop();
    c.receive({ id, kind: "final", text: "检查项目测试" });
    expect(draft()).toBe("原草稿\n检查项目测试");
    expect(c.state.phase).toBe("idle");
    expect(adapter.send).not.toHaveBeenCalled();
  });
  it("opens keyboard-first background input with one shared draft", () => {
    const { c, adapter, draft } = setup("已有内容");
    c.open(target);
    expect(c.state.phase).toBe("review");
    expect(c.state.background).toBe(true);
    expect(c.state.text).toBe("已有内容");
    expect(adapter.start).not.toHaveBeenCalled();
    c.edit("改过的内容");
    expect(draft()).toBe("改过的内容");
  });
  it("preserves typing outside the dictated span", () => {
    const range = new VoiceDraftRange("前文");
    const first = range.apply("前文", "语音")!;
    expect(range.apply("新" + first + " 后文", "识别修订")).toBe("新前文\n识别修订 后文");
  });
  it("stops and preserves user edits inside the dictated span", async () => {
    const { c, type, draft, adapter } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "partial", text: "原始识别" });
    type("我手动改了识别文字");
    c.receive({ id, kind: "partial", text: "识别的新版本" });
    expect(c.state.phase).toBe("idle");
    expect(c.state.error).toBeUndefined();
    expect(draft()).toBe("我手动改了识别文字");
    expect(adapter.stop).toHaveBeenCalledWith(id, true);
    c.receive({ id, kind: "final", text: "迟到结果" });
    expect(draft()).toBe("我手动改了识别文字");
    await c.cancel();
  });
  it("lets the user correct a live recognition result without showing editor chrome", async () => {
    const { c, adapter, draft } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "partial", text: "错误识别" });
    c.edit("修正后的任务");
    expect(c.state.phase).toBe("review");
    expect(c.state.text).toBe("修正后的任务");
    expect(draft()).toBe("修正后的任务");
    expect(adapter.stop).toHaveBeenCalledWith(id, true);
    c.receive({ id, kind: "partial", text: "迟到的识别" });
    expect(draft()).toBe("修正后的任务");
  });
  it("holds send until final recognition, locks destination, and deduplicates clicks", async () => {
    let finish!: () => void;
    const { c, adapter } = setup("已有草稿", {
      send: vi.fn(() => new Promise<void>((r) => (finish = r))),
    });
    const destination = { ...target };
    await c.start(destination);
    const id = c.state.id;
    destination.sessionId = "other";
    c.receive({ id, kind: "partial", text: "执行测试" });
    await c.requestSend();
    await c.requestSend();
    expect(adapter.send).not.toHaveBeenCalled();
    c.receive({ id, kind: "final", text: "执行测试并修复" });
    await c.requestSend();
    expect(adapter.send).toHaveBeenCalledExactlyOnceWith(target, "已有草稿\n执行测试并修复");
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(c.state.phase).toBe("idle");
  });
  it("cancels a pending voice send before late final results arrive", async () => {
    const { c, adapter, draft } = setup();
    await c.start(target);
    const old = c.state.id;
    c.receive({ id: old, kind: "partial", text: "保留已识别文字" });
    await c.requestSend();
    await c.cancel();
    await c.start(target);
    const current = c.state.id;
    c.receive({ id: old, kind: "final", text: "迟到发送" });
    expect(c.state.id).toBe(current);
    expect(draft()).toBe("保留已识别文字");
    expect(adapter.send).not.toHaveBeenCalled();
    await c.cancel();
  });
  it("ignores a start failure after cancel and restart", async () => {
    let reject!: (error: Error) => void;
    const { c } = setup("", {
      start: vi
        .fn()
        .mockImplementationOnce(() => new Promise((_, r) => (reject = r)))
        .mockResolvedValue(undefined),
    });
    const old = c.start(target);
    await c.cancel();
    await c.start(target);
    const current = c.state.id;
    reject(Error("old"));
    await old;
    expect(c.state.id).toBe(current);
    expect(c.state.phase).toBe("starting");
    await c.cancel();
  });
  it("retains the full draft when submission fails", async () => {
    const { c, draft } = setup("保留任务", {
      send: async () => {
        throw Error("Agent 不可用");
      },
    });
    c.open(target);
    await c.requestSend();
    expect(c.state.phase).toBe("error");
    expect(draft()).toBe("保留任务");
    expect(c.state.text).toBe("保留任务");
    await c.cancel();
  });
  it("bounds microphone time without automatically sending", async () => {
    vi.useFakeTimers();
    const { c, adapter } = setup();
    await c.start(target);
    c.receive({ id: c.state.id, kind: "ready" });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(c.state.phase).toBe("processing");
    expect(adapter.send).not.toHaveBeenCalled();
    await c.cancel();
  });
});
describe("spoken send command", () => {
  it("requires an exact separately recognized command", () => {
    expect(isVoiceSendCommand("确认发送。")).toBe(true);
    expect(isVoiceSendCommand("Lumo，发送。")).toBe(true);
    expect(isVoiceSendCommand("Lumo, send!")).toBe(true);
    for (const text of [
      "发送",
      "请发送",
      "给发送按钮添加 Lumo 图标",
      "不要 Lumo 发送",
      "Lumo 发送按钮",
    ])
      expect(isVoiceSendCommand(text)).toBe(false);
  });
  it("does not send from partial text or silence alone", async () => {
    const { c, adapter } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "partial", text: "给 Lumo 发送按钮添加提示" });
    c.receive({ id, kind: "final", text: "给 Lumo 发送按钮添加提示" });
    expect(adapter.send).not.toHaveBeenCalled();
    expect(c.state.phase).toBe("idle");
  });
  it("strips the explicit command and sends only after final recognition once", async () => {
    const { c, adapter, draft } = setup("前置内容");
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "partial", text: "运行测试。Lumo，发送" });
    c.receive({ id, kind: "utterance", text: "运行测试。Lumo，发送", utterance: "Lumo，发送" });
    expect(c.state.phase).toBe("processing");
    expect(draft()).toBe("前置内容\n运行测试。");
    expect(adapter.send).not.toHaveBeenCalled();
    c.receive({
      id,
      kind: "final",
      text: "运行测试。Lumo，发送。",
      utterance: "Lumo，发送。",
      confirmed: true,
    });
    await Promise.resolve();
    expect(adapter.send).toHaveBeenCalledExactlyOnceWith(target, "前置内容\n运行测试。");
  });
  it("withdraws a spoken send when final recognition revises the command into content", async () => {
    const { c, adapter, draft } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "utterance", text: "检查按钮。确认发送", utterance: "确认发送" });
    c.receive({ id, kind: "final", text: "检查按钮。确认发送按钮的样式" });
    expect(adapter.send).not.toHaveBeenCalled();
    expect(draft()).toBe("检查按钮。确认发送按钮的样式");
    expect(c.state.phase).toBe("idle");
  });
  it("queues Send clicked during finalization", async () => {
    const { c, adapter } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "partial", text: "整理修改" });
    await c.stop();
    await c.requestSend();
    c.receive({ id, kind: "final", text: "整理修改并测试", confirmed: true });
    expect(adapter.send).toHaveBeenCalledExactlyOnceWith(target, "整理修改并测试");
  });
  it.each(["不要确认发送", "请确认发送", "确认发送按钮"])(
    "withdraws a command revised into %s",
    async (utterance) => {
      const { c, adapter, draft } = setup();
      await c.start(target);
      const id = c.state.id;
      c.receive({ id, kind: "ready" });
      c.receive({ id, kind: "utterance", text: "整理修改 确认发送", utterance: "确认发送" });
      c.receive({ id, kind: "final", text: "整理修改 " + utterance, utterance, confirmed: true });
      expect(adapter.send).not.toHaveBeenCalled();
      expect(draft()).toBe("整理修改 " + utterance);
    },
  );
  it("never auto sends an unconfirmed stop timeout", async () => {
    const { c, adapter, draft } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "utterance", text: "整理修改 确认发送", utterance: "确认发送" });
    c.receive({
      id,
      kind: "final",
      text: "整理修改 确认发送",
      utterance: "确认发送",
      confirmed: false,
    });
    expect(adapter.send).not.toHaveBeenCalled();
    expect(draft()).toBe("整理修改 确认发送");
  });
  it("does not send an empty command or send after an ASR error", async () => {
    const { c, adapter } = setup();
    await c.start(target);
    const id = c.state.id;
    c.receive({ id, kind: "ready" });
    c.receive({ id, kind: "utterance", text: "Lumo发送", utterance: "Lumo发送" });
    expect(adapter.send).not.toHaveBeenCalled();
    expect(c.state.phase).toBe("listening");
    await c.cancel();
    await c.start(target);
    const next = c.state.id;
    c.receive({ id: next, kind: "ready" });
    c.receive({ id: next, kind: "utterance", text: "测试。Lumo发送", utterance: "Lumo发送" });
    c.receive({ id: next, kind: "error", text: "中断" });
    c.receive({ id: next, kind: "final", text: "测试。Lumo发送" });
    expect(adapter.send).not.toHaveBeenCalled();
    await c.cancel();
  });
});
