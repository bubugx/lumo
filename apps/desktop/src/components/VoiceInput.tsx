import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button, Checkbox, Textarea } from "@lumo/ui";
import { canAnimate, isReducedMotion, subscribeMotion } from "@lumo/ui/motion";
import { ArrowUp, Check, Mic, Settings2, Square } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "../lib/bridge";
import {
  initVoice,
  startVoice,
  useVoice,
  useVoiceSettings,
  setVoiceSettings,
  voice,
  voiceShortcut,
} from "../lib/voice";
import { VOICE_ENTER_MS, VOICE_EXIT_MS } from "../lib/voice-motion";
import { emptyVoice, type VoiceState, type VoiceTarget } from "../lib/voice-controller";
import { useHub } from "../lib/store";
import "../voice.less";

export function VoiceButton({
  target,
  disabled = false,
}: {
  target: VoiceTarget;
  disabled?: boolean;
}) {
  const state = useVoice((s) => s.state);
  const own =
    state.target?.workspaceId === target.workspaceId &&
    state.target?.sessionId === target.sessionId &&
    !state.background;
  const recording = own && ["starting", "listening"].includes(state.phase);
  const blocked =
    disabled ||
    (state.phase !== "idle" && !own) ||
    (own && ["processing", "sending"].includes(state.phase));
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
        else void startVoice(target);
      }}
    >
      {recording ? <Square size={13} fill="currentColor" /> : <Mic size={17} />}
    </Button>
  );
}
export function VoicePanel({
  state,
  action,
  overlay = true,
  exiting = false,
  safeTop = 0,
  platform = /Mac/.test(navigator.platform) ? "mac" : "windows",
}: {
  state: VoiceState;
  action: (action: string) => void;
  overlay?: boolean;
  exiting?: boolean;
  safeTop?: number;
  platform?: "mac" | "windows";
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const surface = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const shapeAnimation = useRef<Animation | null>(null);
  const contentAnimation = useRef<Animation | null>(null);
  const entered = useRef(false);
  const [animate, setAnimate] = useState(() => canAnimate());
  useEffect(() => subscribeMotion(() => setAnimate(canAnimate())), []);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.max(34, Math.min(76, element.scrollHeight))}px`;
  }, [state.text]);
  const recording = ["starting", "listening"].includes(state.phase);
  const busy = exiting || ["processing", "sending", "starting"].includes(state.phase);
  useLayoutEffect(() => {
    const panel = surface.current;
    const body = content.current;
    if (!panel || !body) return;
    const first = !entered.current;
    entered.current = true;
    const panelStyle = getComputedStyle(panel);
    const bodyStyle = getComputedStyle(body);
    const fromClip = panelStyle.clipPath;
    const fromBody = {
      opacity: bodyStyle.opacity,
      transform: bodyStyle.transform,
      filter: bodyStyle.filter,
    };
    shapeAnimation.current?.cancel();
    contentAnimation.current?.cancel();
    if (!animate || (!first && !exiting && fromClip === "none")) return;
    const { width, height } = panel.getBoundingClientRect();
    const notched = platform === "mac" && safeTop > 0;
    const topHeight = notched ? safeTop : 12;
    const inset = Math.max(0, (width - (notched ? 184 : 112)) / 2);
    const collapsed = `inset(0px ${inset}px ${Math.max(0, height - topHeight)}px round ${notched ? "0 0 12px 12px" : "16px"})`;
    const expanded = `inset(0px 0px 0px round ${notched ? "0 0 20px 20px" : "19px"})`;
    const frames: Keyframe[] = [
      { clipPath: first ? collapsed : fromClip === "none" ? expanded : fromClip },
      { clipPath: exiting ? collapsed : expanded },
    ];
    if (first && !exiting && notched)
      frames.splice(1, 0, {
        offset: 0.38,
        clipPath: `inset(0px 26px ${Math.max(0, height - 68)}px round 0 0 18px 18px)`,
      });
    shapeAnimation.current = panel.animate(frames, {
      duration: exiting ? VOICE_EXIT_MS : VOICE_ENTER_MS,
      easing: exiting ? "cubic-bezier(.4,0,1,1)" : "cubic-bezier(.22,1,.36,1)",
      fill: "both",
    });
    contentAnimation.current = body.animate(
      [
        first ? { opacity: 0, transform: "translateY(-5px)", filter: "blur(3px)" } : fromBody,
        exiting
          ? { opacity: 0, transform: "translateY(-4px)", filter: "blur(2px)" }
          : { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
      ],
      {
        duration: exiting ? 140 : 380,
        delay: first && !exiting ? 70 : 0,
        easing: "cubic-bezier(.16,1,.3,1)",
        fill: "both",
      },
    );
  }, [animate, exiting, safeTop, platform]);
  useEffect(
    () => () => {
      shapeAnimation.current?.cancel();
      contentAnimation.current?.cancel();
    },
    [],
  );
  useEffect(() => {
    if (!exiting) input.current?.focus();
  }, [exiting]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (exiting || event.repeat || event.isComposing) return;
      if (event.key === "Escape" && state.phase !== "sending") {
        event.preventDefault();
        action("cancel");
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && state.text.trim()) {
        event.preventDefault();
        action("send");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [action, state.phase, state.text, exiting]);
  const status =
    state.phase === "starting"
      ? "正在连接麦克风…"
      : state.phase === "listening"
        ? "聆听中 · 说「确认发送」"
        : state.phase === "processing"
          ? state.command
            ? "口令已收到…"
            : "正在识别…"
          : state.phase === "sending"
            ? "正在发送…"
            : state.phase === "error"
              ? "草稿已保留，可重试"
              : "Esc 收起 · 说「确认发送」可发送";
  return (
    <section
      ref={surface}
      className={`voice-panel ${overlay ? `voice-system voice-${platform}${safeTop > 0 ? " voice-notched" : ""}` : ""}`}
      style={
        { "--voice-level": state.level, "--voice-safe-top": `${safeTop + 6}px` } as CSSProperties
      }
      data-phase={state.phase}
      data-animate={animate && !exiting}
      data-exiting={exiting}
      aria-label="快捷输入"
      aria-busy={busy}
    >
      {platform === "mac" && safeTop > 0 && (
        <div className="voice-hardware-clearance" aria-hidden="true" />
      )}
      <span className="voice-neon" aria-hidden="true" />
      <div className="voice-content" ref={content}>
        <Textarea
          ref={input}
          rows={1}
          className="voice-input"
          aria-label="快捷输入内容"
          placeholder="想让 Agent 做什么？"
          value={state.text}
          readOnly={busy || recording}
          onChange={(event) => action("edit:" + event.target.value)}
        />
        <footer className="voice-footer">
          <div className="voice-caption">
            <span title={state.target?.name}>{state.target?.name || "当前会话"}</span>
            <small role="status">{status}</small>
          </div>
          <Button
            type="button"
            className={`voice-mic${recording ? " is-listening" : ""}`}
            aria-label={recording ? "结束语音输入" : "语音输入"}
            aria-pressed={recording}
            disabled={busy}
            title={recording ? "结束语音输入" : "语音输入"}
            onClick={() => action(recording ? "stop" : "record")}
          >
            {recording ? <Square size={13} fill="currentColor" /> : <Mic size={18} />}
          </Button>
          <Button
            type="button"
            className="voice-send"
            aria-label="发送消息"
            title="发送 · ⌘ / Ctrl + Enter"
            disabled={busy || !state.text.trim()}
            onClick={() => action("send")}
          >
            <ArrowUp size={19} />
          </Button>
        </footer>
      </div>
    </section>
  );
}
export function VoiceSurface({
  state,
  ...props
}: Omit<Parameters<typeof VoicePanel>[0], "exiting">) {
  const visible = state.phase !== "idle";
  const retained = useRef<VoiceState | undefined>(visible ? state : undefined);
  const [finished, setFinished] = useState(!visible);
  const [reduced, setReduced] = useState(() => isReducedMotion());
  useEffect(() => subscribeMotion(() => setReduced(isReducedMotion())), []);
  if (visible) retained.current = state;
  useEffect(() => {
    if (visible) {
      setFinished(false);
      return;
    }
    if (reduced) {
      retained.current = undefined;
      setFinished(true);
      return;
    }
    const timer = setTimeout(() => {
      retained.current = undefined;
      setFinished(true);
    }, VOICE_EXIT_MS);
    return () => clearTimeout(timer);
  }, [visible, reduced]);
  if ((!visible && finished) || !retained.current) return null;
  return <VoicePanel {...props} state={visible ? state : retained.current} exiting={!visible} />;
}
export function VoiceHost() {
  useEffect(() => {
    void initVoice().catch((error) => useHub.getState().notify(String(error)));
  }, []);
  const state = useVoice((s) => s.state);
  useEffect(() => {
    if (state.phase === "error") {
      useHub.getState().notify((state.error || "语音识别中断").replace(/^Error:\s*/, ""));
      if (!state.background) void voice.cancel();
    }
  }, [state.phase, state.background, state.error]);
  useEffect(() => {
    if (state.background || state.phase === "idle") return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        void voice.cancel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [state.background, state.phase]);
  return null;
}
export function VoiceOverlay() {
  const [state, setState] = useState<VoiceState>(emptyVoice);
  const [safeTop, setSafeTop] = useState<number | null>(null);
  useEffect(() => {
    let disposed = false;
    void call<number>("voice_geometry")
      .then((top) => {
        if (!disposed) setSafeTop(top);
      })
      .catch(() => {
        if (!disposed) setSafeTop(0);
      });
    const ready = listen<VoiceState>("voice-state", (event) => {
      if (!disposed) setState(event.payload);
    });
    void ready.then(() => call("voice_action", { action: "sync" }));
    return () => {
      disposed = true;
      void ready.then((unlisten) => unlisten());
    };
  }, []);
  return safeTop === null ? null : (
    <VoiceSurface
      state={state}
      safeTop={safeTop}
      action={(action) => {
        void call("voice_action", { action });
      }}
    />
  );
}
export function VoiceSettingsPanel() {
  const { settings, busy, error } = useVoiceSettings();
  return (
    <section className="setting-section voice-settings">
      <h2>
        <Mic size={17} />
        语音输入
      </h2>
      <div className="setting-row">
        <div>
          <strong>后台快捷键</strong>
          <p>
            在其他应用中按 <kbd>{voiceShortcut}</kbd> 展开快捷输入框。录音时再按一次结束，Esc 收起。
          </p>
        </div>
        <Checkbox
          checked={settings.background}
          disabled={busy}
          aria-label="启用后台语音快捷键"
          onChange={(event) => void setVoiceSettings({ background: event.target.checked })}
        />
      </div>
      <div className="setting-row">
        <div>
          <strong>识别语言</strong>
          <p>
            使用系统语音识别。macOS 可能由 Apple 联网处理；Windows 需要安装对应语言的语音识别包。
          </p>
        </div>
        <select
          aria-label="语音识别语言"
          value={settings.language}
          disabled={busy}
          onChange={(e) => void setVoiceSettings({ language: e.target.value as "zh-CN" | "en-US" })}
        >
          <option value="zh-CN">简体中文</option>
          <option value="en-US">English (US)</option>
        </select>
      </div>
      <p className="voice-settings-note">
        <Check size={14} />
        仅在点击麦克风后录音，识别文字直接进入输入框。说完内容后停顿，再单独说「确认发送」即可发送。
      </p>
      {error && <p role="alert">{error}</p>}
      {!desktop && <p>请在桌面应用中体验系统语音输入与全局快捷键。</p>}
      <Button
        className="voice-settings-link"
        onClick={() =>
          void call("voice_open_settings").catch((error) => useHub.getState().notify(String(error)))
        }
      >
        <Settings2 size={14} />
        打开系统语音设置
      </Button>
    </section>
  );
}
