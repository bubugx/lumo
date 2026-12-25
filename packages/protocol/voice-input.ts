/** Each microphone run owns a generation. */
export type VoicePhase =
  "idle" | "starting" | "listening" | "processing" | "review" | "sending" | "error";
export type VoiceTarget = {
  sessionId?: string;
  workspaceId: string;
  name: string;
  composerId?: string;
};
export type VoiceState = {
  phase: VoicePhase;
  id: string;
  text: string;
  level: number;
  startedAt: number;
  target?: VoiceTarget;
  error?: string;
  command?: boolean;
};
export type VoiceEvent = {
  id: string;
  kind: string;
  text?: string;
  level?: number;
  utterance?: string;
  confirmed?: boolean;
};
export type VoiceAdapter = {
  start: (id: string) => Promise<void>;
  stop: (id: string, cancel: boolean) => Promise<void>;
  read: (target: VoiceTarget) => string;
  write: (target: VoiceTarget, text: string) => void;
  send: (target: VoiceTarget, text: string) => Promise<void>;
  changed: (state: VoiceState) => void;
};
export const emptyVoice: VoiceState = {
  phase: "idle",
  id: "",
  text: "",
  level: 0,
  startedAt: 0,
};
const voiceSendCommands = ["确认发送", "lumo发送", "lumosend"];
const normalizedCommand = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\s，。！？、,.!?：:;；]/g, "")
    .toLowerCase();
export function isVoiceSendCommand(utterance: string) {
  return voiceSendCommands.includes(normalizedCommand(utterance));
}
export function stripVoiceSendCommand(text: string) {
  // Match the same variants as command detection, preserving the original draft.
  let suffix = "";
  for (let i = text.length - 1; i >= 0; i--) {
    suffix = normalizedCommand(text[i]) + suffix;
    if (voiceSendCommands.includes(suffix)) return text.slice(0, i).trimEnd();
    if (!voiceSendCommands.some((command) => command.endsWith(suffix))) break;
  }
  return text.trimEnd();
}
/** Preserve edits outside our insertion. Editing the dictated span gives ownership back to typing. */
export class VoiceDraftRange {
  private previous: string;
  private start: number;
  private end: number;
  constructor(text: string) {
    this.previous = text;
    this.start = text.length;
    this.end = text.length;
  }
  apply(current: string, transcript: string): string | undefined {
    if (current !== this.previous) {
      let left = 0;
      while (
        left < current.length &&
        left < this.previous.length &&
        current[left] === this.previous[left]
      )
        left++;
      let right = 0;
      while (
        right < current.length - left &&
        right < this.previous.length - left &&
        current[current.length - 1 - right] === this.previous[this.previous.length - 1 - right]
      )
        right++;
      const oldEnd = this.previous.length - right;
      const delta = current.length - this.previous.length;
      if (oldEnd <= this.start && left < this.start) {
        this.start += delta;
        this.end += delta;
      } else if (left < this.end || (this.start === this.end && left === this.start)) {
        const owned = this.previous.slice(this.start, this.end);
        const location = owned ? current.indexOf(owned) : -1;
        if (location < 0 || current.indexOf(owned, location + owned.length) >= 0) return undefined;
        this.start = location;
        this.end = location + owned.length;
      }
    }
    // The separator belongs to this run, so recognition revisions replace rather than append.
    const separator =
      this.start > 0 && !/\s$/.test(current.slice(0, this.start)) && transcript ? "\n" : "";
    const insertion = separator + transcript;
    const next = current.slice(0, this.start) + insertion + current.slice(this.end);
    this.end = this.start + insertion.length;
    this.previous = next;
    return next;
  }
}
export class VoiceController {
  state: VoiceState = { ...emptyVoice };
  private limit?: ReturnType<typeof setTimeout>;
  private range?: VoiceDraftRange;
  private sendAfterStop = false;
  private commandSeen = false;
  private manualSend = false;
  constructor(
    private adapter: VoiceAdapter,
    private createId: () => string = () => crypto.randomUUID(),
  ) {}
  private patch(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch };
    this.adapter.changed(this.state);
  }
  private clearTimers() {
    clearTimeout(this.limit);
    this.limit = undefined;
  }
  async start(target: VoiceTarget) {
    if (!["idle", "review", "error"].includes(this.state.phase)) return;
    let text: string;
    try {
      text = this.adapter.read(target);
    } catch (error) {
      this.fail(String(error));
      return;
    }
    this.sendAfterStop = false;
    this.commandSeen = false;
    this.manualSend = false;
    this.range = new VoiceDraftRange(text);
    const id = this.createId();
    this.patch({
      ...emptyVoice,
      id,
      target: { ...target },
      text,
      phase: "starting",
      startedAt: Date.now(),
    });
    this.limit = setTimeout(() => {
      void this.stop();
    }, 90_000);
    try {
      await this.adapter.start(id);
      if (
        this.state.id !== id ||
        !["starting", "listening", "processing"].includes(this.state.phase)
      )
        await this.adapter.stop(id, true).catch(() => {});
      // A stop sent before the native helper registered this ID is a no-op.
      else if (this.state.phase === "processing") await this.adapter.stop(id, false);
    } catch (error) {
      if (
        this.state.id === id &&
        ["starting", "listening", "processing"].includes(this.state.phase)
      )
        this.fail(String(error));
    }
  }
  receive(event: VoiceEvent) {
    if (
      event.id !== this.state.id ||
      !["starting", "listening", "processing"].includes(this.state.phase)
    )
      return;
    if (event.kind === "ready" && this.state.phase === "starting") {
      this.patch({ phase: "listening" });
    }
    if (event.kind === "level" && this.state.phase === "listening") {
      const level = Math.max(0, Math.min(1, event.level || 0));
      this.patch({ level });
    }
    if (event.kind === "error") {
      this.sendAfterStop = false;
      this.fail(event.text || "语音识别中断，请重试。");
      return;
    }
    if (
      event.kind === "utterance" &&
      this.state.phase === "listening" &&
      isVoiceSendCommand(event.utterance || "")
    ) {
      this.commandSeen = true;
      if (!this.dictate(stripVoiceSendCommand(event.text || ""))) return;
      if (this.state.text.trim()) {
        this.patch({ command: true });
        void this.requestSend(true);
      }
      return;
    }
    if (event.kind === "partial" || event.kind === "final") {
      if (
        event.kind === "final" &&
        this.commandSeen &&
        (!isVoiceSendCommand(event.utterance || "") || event.confirmed !== true)
      ) {
        this.commandSeen = false;
        this.sendAfterStop = this.manualSend;
        this.patch({ command: false });
      }
      const transcript = this.commandSeen
        ? stripVoiceSendCommand(event.text || "")
        : event.text || "";
      if (!this.dictate(transcript)) return;
      if (event.kind === "final") {
        this.clearTimers();
        if (this.sendAfterStop && event.confirmed === false) {
          this.sendAfterStop = false;
          this.fail("未能确认最终识别结果，文字已保留，请检查后手动发送。");
          return;
        }
        const send = this.sendAfterStop;
        this.patch({ phase: "review", level: 0 });
        if (send) void this.commit();
        else this.patch({ ...emptyVoice });
      }
    }
  }
  private dictate(transcript: string) {
    if (!this.state.target || !this.range) return false;
    try {
      const next = this.range.apply(this.adapter.read(this.state.target), transcript);
      if (next === undefined) {
        // Typing takes ownership silently; cancellation fences late recognition and sends.
        void this.cancel();
        return false;
      }
      this.adapter.write(this.state.target, next);
      this.patch({ text: next });
      return true;
    } catch (error) {
      this.sendAfterStop = false;
      void this.adapter.stop(this.state.id, true).catch(() => {});
      this.fail(String(error));
      return false;
    }
  }
  private fail(error: string) {
    this.clearTimers();
    this.patch({ phase: "error", level: 0, error });
  }
  async stop() {
    if (!["starting", "listening"].includes(this.state.phase)) return;
    const id = this.state.id;
    this.clearTimers();
    this.patch({ phase: "processing", level: 0 });
    try {
      await this.adapter.stop(id, false);
    } catch (error) {
      if (id === this.state.id && this.state.phase === "processing") {
        this.sendAfterStop = false;
        this.fail(String(error));
      }
    }
  }
  async requestSend(spoken = false) {
    if (!spoken) this.manualSend = true;
    if (["starting", "listening"].includes(this.state.phase)) {
      this.sendAfterStop = true;
      await this.stop();
    } else if (this.state.phase === "processing") this.sendAfterStop = true;
    else await this.commit();
  }
  async cancel() {
    if (this.state.phase === "sending") return;
    const id = this.state.id;
    this.clearTimers();
    this.sendAfterStop = false;
    this.commandSeen = false;
    this.manualSend = false;
    this.range = undefined;
    this.patch({ ...emptyVoice });
    if (id) await this.adapter.stop(id, true).catch(() => {});
  }
  private async commit() {
    if (!["review", "error"].includes(this.state.phase) || !this.state.target) return;
    const { id, target } = this.state;
    let text: string;
    try {
      text = this.adapter.read(target).trim();
    } catch (error) {
      this.fail(String(error));
      return;
    }
    if (!text) {
      this.patch({ ...emptyVoice });
      return;
    }
    this.patch({ phase: "sending", text, error: undefined });
    try {
      await this.adapter.send(target, text);
      if (this.state.id === id) this.patch({ ...emptyVoice });
    } catch (error) {
      if (this.state.id === id) this.fail(String(error));
    }
  }
}
