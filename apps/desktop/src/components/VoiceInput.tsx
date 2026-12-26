import { useEffect, useRef, type CSSProperties } from "react";
import { Button } from "@lumo/ui";
import { message } from "@lumo/ui/dom";
import { Select } from "@lumo/ui/select";
import { Mic, Settings2 } from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { voiceHelp } from "../lib/voice-help";
import {
  initVoice,
  setVoiceLanguage,
  startVoice,
  useVoice,
  useVoiceLanguage,
  voice,
} from "../lib/voice";
import "../voice.less";

function VoiceMeter({ level, starting = false }: { level: number; starting?: boolean }) {
  return (
    <span
      className="voice-meter"
      data-starting={starting}
      style={{ "--voice-level": level } as CSSProperties}
      aria-hidden="true"
    >
      {[0, 1, 2, 3, 4].map((bar) => (
        <i key={bar} style={{ "--voice-bar": bar } as CSSProperties} />
      ))}
    </span>
  );
}

export function VoiceButton({
  composerId,
  disabled = false,
}: {
  composerId: string;
  disabled?: boolean;
}) {
  const state = useVoice((s) => s.state);
  const own = state.target?.composerId === composerId;
  const recording = own && ["starting", "listening"].includes(state.phase);
  const blocked =
    disabled ||
    state.continuous ||
    (["starting", "listening"].includes(state.phase) && !own) ||
    ["processing", "sending"].includes(state.phase);
  return (
    <Button
      type="button"
      className={`icon-button voice-trigger${recording ? " is-active" : ""}`}
      aria-label={recording ? "结束语音输入" : "语音输入"}
      aria-pressed={recording}
      title={recording ? "正在聆听 · 再次点击结束；停顿后说「确认发送」可发送" : "语音输入"}
      disabled={blocked}
      onClick={() => {
        if (recording) void voice.stop();
        else
          void startVoice(composerId).catch((error) => useHub.getState().notify(errorText(error)));
      }}
    >
      {recording ? (
        <VoiceMeter level={state.level} starting={state.phase === "starting"} />
      ) : (
        <Mic size={17} />
      )}
    </Button>
  );
}

function openSpeechSettings(section?: string) {
  void call("voice_open_settings", { section }).catch((error) =>
    useHub.getState().notify(errorText(error)),
  );
}

export function VoiceHost() {
  const dismiss = useRef<() => void>(undefined);
  const { phase, continuous, error } = useVoice((store) => store.state);
  useEffect(() => {
    void initVoice().catch((error) => useHub.getState().notify(errorText(error)));
    return () => dismiss.current?.();
  }, []);
  useEffect(() => {
    if (continuous) return;
    if (phase === "starting") dismiss.current?.();
    if (phase !== "error") return;
    const reason = errorText(error || "语音识别中断");
    const help = voiceHelp(reason);
    if (help) {
      dismiss.current?.();
      dismiss.current = message(help.title, "warning", {
        duration: 0,
        description: help.description,
        action: { label: help.label, onClick: () => openSpeechSettings(help.section) },
      });
    } else useHub.getState().notify(reason);
    void voice.cancel();
  }, [continuous, error, phase]);
  useEffect(() => {
    if (continuous || !["starting", "listening", "processing"].includes(phase)) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        void voice.cancel();
      }
    };
    window.addEventListener("keydown", cancel);
    const visibilityChanged = () => {
      if (document.hidden) void voice.cancel();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.removeEventListener("keydown", cancel);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [continuous, phase]);
  return null;
}

export function DictationSettings() {
  const language = useVoiceLanguage((state) => state.language);
  return (
    <section className="setting-section" aria-label="会话语音输入">
      <h2>会话语音输入</h2>
      <div className="setting-row">
        <div>
          <strong>识别语言</strong>
          <p>点击会话输入框的麦克风即可转写，文字可以编辑后再发送。</p>
        </div>
        <Select
          label="语音识别语言"
          value={language}
          onValueChange={(value) => {
            try {
              setVoiceLanguage(value === "en-US" ? "en-US" : "zh-CN");
            } catch (error) {
              useHub.getState().notify(errorText(error));
            }
          }}
          options={[
            { value: "zh-CN", label: "简体中文" },
            { value: "en-US", label: "English (US)" },
          ]}
        />
      </div>
      {desktop && (
        <Button type="button" className="secondary" onClick={() => openSpeechSettings()}>
          <Settings2 size={14} />
          打开系统语音设置
        </Button>
      )}
    </section>
  );
}
