import { localize } from "./mobile-copy";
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
    "not-allowed": localize(
      "请在系统设置中允许 Lumo 使用麦克风和语音识别。",
      "Allow microphone access and speech recognition for Lumo in system settings.",
    ),
    network: localize(
      "语音识别网络中断，已保留识别文字，请重试。",
      "The speech recognition connection dropped. Your text is saved. Try again.",
    ),
    "language-not-supported": localize(
      "系统没有安装当前识别语言，请检查语音识别语言包。",
      "The speech language is missing from the system. Check your speech recognition language packs.",
    ),
    "no-speech": localize(
      "没有识别到语音，检查麦克风后重试。",
      "Could not recognize speech. Check the microphone and try again.",
    ),
    "speech-timeout": localize(
      "没有检测到语音，可以重新开始。",
      "No speech was detected. You can start again.",
    ),
    interrupted: localize(
      "语音输入已中断，已保留文字。",
      "Dictation was interrupted. Your text is saved.",
    ),
  })[code] ||
  localize(
    "语音识别暂不可用，已保留文字，请检查系统语音服务后重试。",
    "Speech recognition is unavailable. Your text is saved. Check the system speech service and try again.",
  );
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
        if (!previous.ended)
          throw Error(
            localize(
              "麦克风仍在释放，请稍后重试。",
              "The microphone is still being released. Try again in a moment.",
            ),
          );
      }
      const module = await this.load();
      if (run.cancelled) return;
      run.module = module;
      if (!module.isRecognitionAvailable())
        throw Error(
          localize(
            "当前设备或浏览器不支持语音识别。可以使用键盘听写，或在系统设置中安装语音服务。",
            "This device or browser does not support speech recognition. Use keyboard dictation or install a speech service in system settings.",
          ),
        );
      const permission = await module.requestPermissionsAsync();
      if (run.cancelled) return;
      if (!permission.granted)
        throw Error(
          permission.canAskAgain
            ? localize(
                "需要麦克风与语音识别权限，允许后可重试。",
                "Microphone and speech recognition permissions are required. Grant access and try again.",
              )
            : localize(
                "请在系统设置中允许 Lumo 使用麦克风与语音识别。",
                "Allow microphone and speech recognition access for Lumo in system settings.",
              ),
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
        this.emit({
          id,
          kind: "error",
          text: localize(
            "系统未能结束识别，文字已保留，请手动发送。",
            "Speech recognition could not finish. Your text is saved. Send it manually.",
          ),
        });
      run.cancelled = true;
      module.abort();
      // Keep the generation fenced until the real native end event arrives.
    }, 7000);
  }
}
