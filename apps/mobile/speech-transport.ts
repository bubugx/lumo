import type { VoiceEvent } from "@lumo/protocol/voice-input";
import { SpeechTranscript, type SpeechResult } from "./speech-transcript";
export type SpeechModule = {
  isRecognitionAvailable(): boolean;
  requestPermissionsAsync(): Promise<{ granted: boolean; canAskAgain: boolean }>;
  start(options: {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    maxAlternatives: number;
    iosTaskHint: "dictation";
    recordingOptions: { persist: boolean };
  }): void;
  stop(): void;
  abort(): void;
  addListener(event: string, listener: (event: any) => void): { remove(): void };
};
type Run = {
  id: string;
  cancelled: boolean;
  started: boolean;
  ended: boolean;
  subscriptions: { remove(): void }[];
  transcript: SpeechTranscript;
  released: Promise<void>;
  release: () => void;
  timer?: ReturnType<typeof setTimeout>;
  commandTimer?: ReturnType<typeof setTimeout>;
  module?: SpeechModule;
};
const friendlyError = (code: string) =>
  ({
    "not-allowed": "请在系统设置中允许 Lumo 使用麦克风和语音识别。",
    network: "语音识别网络中断，已保留识别文字，请重试。",
    "language-not-supported": "系统没有安装当前识别语言，请检查语音识别语言包。",
    "no-speech": "没有识别到语音，检查麦克风后重试。",
    "speech-timeout": "没有检测到语音，可以重新开始。",
    interrupted: "语音输入已中断，已保留文字。",
  })[code] || "语音识别暂不可用，已保留文字，请检查系统语音服务后重试。";
export class MobileSpeechTransport {
  private active?: Run;
  private nativeRun?: Run;
  constructor(
    private load: () => Promise<SpeechModule>,
    private mode: "cumulative" | "segments",
    private emit: (event: VoiceEvent) => void,
  ) {}
  private finish(run: Run) {
    if (run.ended) return;
    run.ended = true;
    clearTimeout(run.timer);
    clearTimeout(run.commandTimer);
    run.subscriptions.forEach((s) => s.remove());
    if (this.nativeRun === run) this.nativeRun = undefined;
    run.release();
  }
  async start(id: string, lang = "zh-CN") {
    const previous = this.nativeRun;
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const run: Run = {
      id,
      cancelled: false,
      started: false,
      ended: false,
      subscriptions: [],
      transcript: new SpeechTranscript(this.mode),
      released,
      release,
    };
    this.active = run;
    try {
      if (previous && !previous.ended) {
        // Native callbacks have no run ID: wait for the old end before subscribing again.
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            previous.released,
            new Promise<void>((resolve) => (timeout = setTimeout(resolve, 2000))),
          ]);
        } finally {
          clearTimeout(timeout);
        }
        if (run.cancelled) return;
        if (!previous.ended) throw Error("麦克风仍在释放，请稍后重试。");
      }
      const module = await this.load();
      if (run.cancelled) return;
      run.module = module;
      if (!module.isRecognitionAvailable())
        throw Error(
          "当前设备或浏览器不支持语音识别。可以使用键盘听写，或在系统设置中安装语音服务。",
        );
      const permission = await module.requestPermissionsAsync();
      if (run.cancelled) return;
      if (!permission.granted)
        throw Error(
          permission.canAskAgain
            ? "需要麦克风与语音识别权限，允许后可重试。"
            : "请在系统设置中允许 Lumo 使用麦克风与语音识别。",
        );
      const on = (name: string, fn: (event: any) => void) =>
        run.subscriptions.push(
          module.addListener(name, (event) => {
            if (!run.cancelled && !run.ended) fn(event);
          }),
        );
      on("start", () => this.emit({ id, kind: "ready" }));
      on("result", (event: SpeechResult) => {
        if (!event.results.length) return;
        run.transcript.result(event);
        clearTimeout(run.commandTimer);
        this.emit({ id, kind: "partial", text: run.transcript.text });
        if (run.transcript.command()) {
          const notify = () => {
            if (!run.cancelled && !run.ended)
              this.emit({
                id,
                kind: "utterance",
                text: run.transcript.text,
                utterance: run.transcript.utterance,
              });
          };
          if (event.isFinal) notify();
          else if (this.mode === "cumulative") run.commandTimer = setTimeout(notify, 700);
        }
      });
      on("error", (event) => {
        this.emit({ id, kind: "error", text: friendlyError(event.error) });
        run.cancelled = true;
        clearTimeout(run.commandTimer);
        module.abort();
      });
      // Always observe end, including cancellation, to separate generations safely.
      run.subscriptions.push(
        module.addListener("end", () => {
          if (run.ended) return;
          const final = run.transcript.final(id);
          const canceled = run.cancelled;
          this.finish(run);
          if (!canceled) this.emit(final);
        }),
      );
      this.nativeRun = run;
      run.started = true;
      module.start({
        lang,
        interimResults: true,
        continuous: true,
        maxAlternatives: 1,
        iosTaskHint: "dictation",
        recordingOptions: { persist: false },
      });
    } catch (error) {
      this.finish(run);
      throw error;
    } finally {
      if (run.cancelled && !run.started) this.finish(run);
    }
  }
  async stop(id: string, cancel: boolean) {
    const run = this.active;
    if (!run || run.id !== id || run.ended) return;
    if (cancel) {
      run.cancelled = true;
      clearTimeout(run.commandTimer);
    }
    const module = run.module;
    if (!run.started || !module) {
      const final = run.transcript.final(id);
      run.cancelled = true;
      this.finish(run);
      if (!cancel) this.emit(final);
      return;
    }
    if (cancel) module.abort();
    else module.stop();
    if (run.ended) return;
    clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      if (run.ended) return;
      if (!run.cancelled)
        this.emit({ id, kind: "error", text: "系统未能结束识别，文字已保留，请手动发送。" });
      run.cancelled = true;
      module.abort();
      // Keep the generation fenced until the real native end event arrives.
    }, 7000);
  }
}
