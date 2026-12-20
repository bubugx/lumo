import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button, Checkbox, Textarea } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { message } from "@lumo/ui/dom";
import { voiceHelp } from "../lib/voice-help";
import { VoiceActivity } from "./VoiceActivity";
import { Popover } from "./Popover";
import type { VoiceOutput } from "../lib/voice-output";
import { canAnimate, isReducedMotion, subscribeMotion } from "@lumo/ui/motion";
import { ArrowUp, ArrowUpRight, CircleHelp, Mic, Settings2, X } from "lucide-react";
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

const automaticVoiceStatus: Partial<Record<VoiceState["phase"], string>> = {
  starting: "正在启动麦克风 · Esc 取消",
  listening: "停顿约 2 秒后自动发送 · Esc 取消",
  processing: "正在完成转写 · Esc 取消",
  review: "检查内容后可手动发送",
  sending: "正在发送…",
};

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
        else void startVoice(target);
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
export function VoicePanel({
  state,
  action,
  overlay = true,
  exiting = false,
  safeTop = 0,
  platform = /Mac/.test(navigator.platform) ? "mac" : "windows",
  output = null,
}: {
  state: VoiceState;
  action: (action: string) => void;
  overlay?: boolean;
  exiting?: boolean;
  safeTop?: number;
  platform?: "mac" | "windows";
  output?: VoiceOutput | null;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const surface = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const shapeAnimation = useRef<Animation | null>(null);
  const contentAnimation = useRef<Animation | null>(null);
  const entered = useRef(false);
  const cancelRequested = useRef(false);
  const [animate, setAnimate] = useState(() => canAnimate());
  const receiptOnly = !!output && state.autoSubmit && state.phase === "review" && !state.text;
  useEffect(() => subscribeMotion(() => setAnimate(canAnimate())), []);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.max(34, Math.min(76, element.scrollHeight))}px`;
  }, [state.text]);
  const recording = ["starting", "listening"].includes(state.phase);
  const help =
    state.phase === "error" ? voiceHelp(state.error || "", platform === "mac") : undefined;
  const busy = exiting || ["processing", "sending", "starting"].includes(state.phase);
  const micLabel = recording ? (state.autoSubmit ? "结束录音并发送" : "结束语音输入") : "语音输入";
  const sendLabel = state.autoSubmit ? "发送给 Lumo 管家" : "发送消息";
  useLayoutEffect(() => {
    const panel = surface.current;
    if (!overlay || !desktop || !panel) return;
    let previous = 0;
    const resize = () => {
      const height = Math.ceil(panel.getBoundingClientRect().height + 24);
      if (height === previous) return;
      previous = height;
      void call("voice_geometry", { height }).catch(() => {});
    };
    const observer = new ResizeObserver(resize);
    observer.observe(panel);
    resize();
    return () => observer.disconnect();
  }, [overlay]);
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
    const attached = platform === "mac";
    const notched = attached && safeTop > 0;
    const topHeight = notched ? safeTop : 8;
    const inset = Math.max(0, (width - (notched ? 184 : 112)) / 2);
    const collapsed = `inset(0px ${inset}px ${Math.max(0, height - topHeight)}px round ${attached ? "0 0 12px 12px" : "16px"})`;
    const expanded = `inset(0px 0px 0px round ${attached ? "0 0 20px 20px" : "19px"})`;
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
    if (exiting) return;
    cancelRequested.current = false;
    const focus = () =>
      (receiptOnly ? surface.current : input.current)?.focus({ preventScroll: true });
    focus();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [exiting, receiptOnly, state.id]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (exiting) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!cancelRequested.current) {
          cancelRequested.current = true;
          action("cancel");
        }
        return;
      }
      if (event.repeat || event.isComposing) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && state.text.trim()) {
        event.preventDefault();
        action("send");
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [action, state.text, exiting]);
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
      aria-label={state.autoSubmit ? "Lumo 管家语音输入" : "快捷输入"}
      aria-busy={busy}
      tabIndex={receiptOnly ? -1 : undefined}
    >
      {platform === "mac" && safeTop > 0 && (
        <div className="voice-hardware-clearance" aria-hidden="true" />
      )}
      <span className="voice-neon" aria-hidden="true" />
      <div className="voice-content" ref={content}>
        {!receiptOnly && (
          <>
            <Textarea
              ref={input}
              rows={1}
              className="voice-input"
              aria-label="快捷输入内容"
              placeholder={state.autoSubmit ? "想让 Lumo 管家做什么？" : "想让 Agent 做什么？"}
              value={state.text}
              readOnly={exiting || ["processing", "sending"].includes(state.phase)}
              onChange={(event) => action("edit:" + event.target.value)}
            />
            <footer className="voice-footer">
              <div className="voice-caption">
                <span title={state.target?.name}>{state.target?.name || "当前会话"}</span>
                {state.autoSubmit && automaticVoiceStatus[state.phase] && (
                  <span role="status" className="voice-status">
                    {automaticVoiceStatus[state.phase]}
                  </span>
                )}
              </div>
              <Button
                type="button"
                className={`voice-mic${recording ? " is-listening" : ""}`}
                aria-label={micLabel}
                aria-pressed={recording}
                disabled={busy}
                title={micLabel}
                onClick={() => action(recording ? "stop" : "record")}
              >
                {recording ? (
                  <VoiceMeter level={state.level} starting={state.phase === "starting"} />
                ) : (
                  <Mic size={18} />
                )}
              </Button>
              <Button
                type="button"
                className="voice-send"
                aria-label={sendLabel}
                title={`${sendLabel} · ⌘ / Ctrl + Enter`}
                disabled={busy || !state.text.trim()}
                onClick={() => action("send")}
              >
                <ArrowUp size={19} />
              </Button>
              {state.autoSubmit && !output && (
                <Button
                  type="button"
                  className="voice-cancel"
                  aria-label="取消快捷语音"
                  title="取消 · Esc"
                  disabled={exiting}
                  onClick={() => action("cancel")}
                >
                  <X size={16} />
                </Button>
              )}
            </footer>
          </>
        )}
        {help && (
          <aside className="voice-help" role="alert">
            <strong>{help.title}</strong>
            <p>{help.description}</p>
            <Button type="button" onClick={() => action("settings:" + help.section)}>
              {help.label}
              <ArrowUpRight size={13} />
            </Button>
          </aside>
        )}
        {state.autoSubmit && state.phase === "error" && !help && (
          <p className="voice-error" role="alert">
            {state.error?.replace(/^Error:\s*/, "") || "语音识别中断，请重试。"}
          </p>
        )}
        {output && <VoiceActivity output={output} action={action} />}
      </div>
    </section>
  );
}
export function VoiceSurface({
  state,
  output = null,
  ...props
}: Omit<Parameters<typeof VoicePanel>[0], "exiting">) {
  const visible = state.phase !== "idle" || !!output;
  const displayState =
    state.phase === "idle" && output
      ? {
          ...emptyVoice,
          phase: "review" as const,
          target: output.target,
          background: true,
          autoSubmit: output.autoSubmit,
        }
      : state;
  const retained = useRef<VoiceState | undefined>(visible ? state : undefined);
  const retainedOutput = useRef(output);
  const [finished, setFinished] = useState(!visible);
  const [reduced, setReduced] = useState(() => isReducedMotion());
  useEffect(() => subscribeMotion(() => setReduced(isReducedMotion())), []);
  if (visible) {
    retained.current = displayState;
    retainedOutput.current = output;
  }
  useEffect(() => {
    if (visible) {
      setFinished(false);
      return;
    }
    if (reduced) {
      retained.current = undefined;
      retainedOutput.current = null;
      setFinished(true);
      return;
    }
    const timer = setTimeout(() => {
      retained.current = undefined;
      retainedOutput.current = null;
      setFinished(true);
    }, VOICE_EXIT_MS);
    return () => clearTimeout(timer);
  }, [visible, reduced]);
  if ((!visible && finished) || !retained.current) return null;
  return (
    <VoicePanel
      {...props}
      output={visible ? output : retainedOutput.current}
      state={visible ? displayState : retained.current}
      exiting={!visible}
    />
  );
}
export function VoiceHost() {
  const dismissPermissionNotice = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => dismissPermissionNotice.current?.(), []);
  useEffect(() => {
    void initVoice().catch((error) => useHub.getState().notify(String(error)));
  }, []);
  const state = useVoice((s) => s.state);
  useEffect(() => {
    if (state.phase === "starting") dismissPermissionNotice.current?.();
    if (state.phase === "error") {
      const error = (state.error || "语音识别中断").replace(/^Error:\s*/, "");
      const help = voiceHelp(error);
      if (help && !state.background) {
        dismissPermissionNotice.current?.();
        dismissPermissionNotice.current = message(help.title, "warning", {
          duration: 0,
          description: help.description,
          action: {
            label: help.label,
            onClick: () =>
              void call("voice_open_settings", { section: help.section }).catch((e) =>
                useHub.getState().notify(String(e)),
              ),
          },
        });
      } else if (!help && !state.autoSubmit) useHub.getState().notify(error);
      if (!state.background) void voice.cancel();
    }
  }, [state.phase, state.background, state.autoSubmit, state.error]);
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
  const [output, setOutput] = useState<VoiceOutput | null>(null);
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
    const geometry = listen<number>("voice-safe-top", (event) => {
      if (!disposed) setSafeTop(event.payload);
    });
    const activity = listen<VoiceOutput | null>("voice-output", (event) => {
      if (!disposed) setOutput(event.payload);
    });
    void Promise.all([ready, geometry, activity]).then(() =>
      call("voice_action", { action: "sync" }),
    );
    return () => {
      disposed = true;
      void ready.then((unlisten) => unlisten());
      void geometry.then((unlisten) => unlisten());
      void activity.then((unlisten) => unlisten());
    };
  }, []);
  return safeTop === null ? null : (
    <VoiceSurface
      state={state}
      output={output}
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
      <div className="voice-settings-heading">
        <h2>
          <Mic size={17} />
          语音输入
        </h2>
        <div className="voice-settings-actions">
          <Button
            type="button"
            className="secondary voice-settings-link"
            disabled={!desktop}
            onClick={() =>
              void call("voice_open_settings").catch((error) =>
                useHub.getState().notify(String(error)),
              )
            }
          >
            <Settings2 size={14} />
            打开系统语音设置
            <ArrowUpRight size={14} aria-hidden="true" />
          </Button>
          <Popover
            label="语音输入使用说明"
            className="voice-settings-help"
            side="bottom"
            trigger={
              <Button type="button" className="secondary voice-settings-link">
                <CircleHelp size={14} aria-hidden="true" />
                使用说明
              </Button>
            }
          >
            <strong>语音输入使用说明</strong>
            <p>
              会话内的麦克风会把识别文字填入输入框。可编辑后发送，也可停顿后单独说「确认发送」。
            </p>
            <p>全局快捷键会立即开始录音，停顿约 2 秒后发给 Lumo 管家。发送前可按 Esc 取消。</p>
            <p>macOS 可能由 Apple 联网识别；Windows 需安装对应语言的语音功能。</p>
          </Popover>
        </div>
      </div>
      <div className="setting-row">
        <div>
          <strong>全局语音快捷键</strong>
          <p>
            <kbd>{voiceShortcut}</kbd> 开始录音，停顿后自动发给 Lumo 管家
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
        </div>
        <Select
          label="语音识别语言"
          value={settings.language}
          disabled={busy}
          onValueChange={(value) => void setVoiceSettings({ language: value as "zh-CN" | "en-US" })}
          options={[
            { value: "zh-CN", label: "简体中文" },
            { value: "en-US", label: "English (US)" },
          ]}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      {!desktop && <p className="voice-settings-note">语音输入仅桌面版可用</p>}
    </section>
  );
}
