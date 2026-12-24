import { create } from "zustand";
import { isReducedMotion } from "@lumo/ui/motion";
import { VOICE_HIDE_DELAY_MS } from "./voice-motion";
import { emitTo, listen } from "@tauri-apps/api/event";
import { call, desktop } from "./bridge";
import { formatShortcut, globalVoiceBinding, useAppShortcuts } from "./app-shortcuts";
import { useHub } from "./store";
import { openLumo, sendLumoMessage } from "./lumo";
import { projectVoiceOutput, type VoiceOutput } from "./voice-output";
import { composerDraftKey, readVoiceDraft, writeVoiceDraft } from "./composer-draft";
import { diagnostic } from "./diagnostics";
import {
  emptyVoice,
  VoiceController,
  type VoiceEvent,
  type VoiceState,
  type VoiceTarget,
} from "./voice-controller";

export const voiceShortcut = formatShortcut(globalVoiceBinding);
export const useVoice = create<{ state: VoiceState }>(() => ({ state: { ...emptyVoice } }));
export const useVoiceOutput = create<{ output: VoiceOutput | null }>(() => ({ output: null }));
const lumoVoiceTarget: VoiceTarget = { workspaceId: "", name: "Lumo 管家" };
// Dismissing the window must also work while an accepted submission is in flight.
// Keep that submission locked in the controller, but fence its late UI updates.
let overlayDismissed = false;
function overlayShouldHide() {
  return overlayDismissed || (voice.state.phase === "idle" && !useVoiceOutput.getState().output);
}
function scheduleOverlayHide() {
  clearTimeout(overlayHideTimer);
  if (desktop && overlayShouldHide())
    overlayHideTimer = setTimeout(
      () => {
        if (overlayShouldHide()) void call("voice_overlay", { visible: false }).catch(() => {});
      },
      isReducedMotion() ? 0 : VOICE_HIDE_DELAY_MS,
    );
}
function revealOverlay() {
  overlayDismissed = false;
  clearTimeout(overlayHideTimer);
  if (desktop) {
    void emitTo("voice", "voice-state", voice.state).catch(() => {});
    void emitTo("voice", "voice-output", useVoiceOutput.getState().output).catch(() => {});
  }
  return call("voice_overlay", { visible: true });
}
let outputRun:
  | {
      target: VoiceTarget;
      baseline: Set<string>;
      sessions: Set<string>;
      request: string;
      messageId?: string;
    }
  | undefined;
function publishOutput(output: VoiceOutput | null) {
  useVoiceOutput.setState({ output });
  if (desktop)
    void emitTo("voice", "voice-output", overlayDismissed ? null : output).catch(() => {});
  scheduleOverlayHide();
}
function refreshOutput() {
  if (!outputRun) return;
  const hub = useHub.getState();
  const run = outputRun;
  if (run.messageId && !run.target.sessionId) return;
  const session = run.target.sessionId
    ? hub.sessions.find((session) => session.id === run.target.sessionId)
    : hub.sessions.find(
        (session) =>
          !run.sessions.has(session.id) && session.workspaceId === run.target.workspaceId,
      );
  if (!run.target.sessionId && session)
    run.target = { ...run.target, sessionId: session.id, name: session.name || "新会话" };
  if (!session && !run.target.sessionId) return;
  const output = {
    target: run.target,
    ...projectVoiceOutput(session, run.baseline, run.request, run.messageId),
    ...(run.messageId ? { autoSubmit: true } : {}),
  };
  const previous = useVoiceOutput.getState().output;
  if (JSON.stringify(output) !== JSON.stringify(previous)) publishOutput(output);
}
export async function closeVoice() {
  overlayDismissed = true;
  outputRun = undefined;
  publishOutput(null);
  if (desktop) void emitTo("voice", "voice-state", emptyVoice).catch(() => {});
  await voice.cancel();
}
export type VoiceSettings = { background: boolean; language: "zh-CN" | "en-US" };
function readSettings(): VoiceSettings {
  try {
    const s = JSON.parse(localStorage.getItem("lumo.voice") || "null");
    return {
      background: s?.background === true,
      language: s?.language === "en-US" ? "en-US" : "zh-CN",
    };
  } catch {
    return { background: false, language: "zh-CN" };
  }
}
export const useVoiceSettings = create<{ settings: VoiceSettings; busy: boolean; error?: string }>(
  () => ({ settings: readSettings(), busy: false }),
);
export async function setVoiceSettings(patch: Partial<VoiceSettings>) {
  if (useVoiceSettings.getState().busy) return;
  const settings = { ...useVoiceSettings.getState().settings, ...patch };
  useVoiceSettings.setState({ busy: true, error: undefined });
  try {
    if ("background" in patch) {
      if (!desktop && settings.background) throw new Error("请在桌面应用中开启全局快捷键。");
      if (desktop) await call("voice_shortcut", { enabled: settings.background });
    }
    localStorage.setItem("lumo.voice", JSON.stringify(settings));
    useVoiceSettings.setState({ settings });
  } catch (error) {
    useVoiceSettings.setState({ error: String(error) });
  } finally {
    useVoiceSettings.setState({ busy: false });
  }
}
function validTarget(target: VoiceTarget) {
  const hub = useHub.getState();
  if (target.workspaceId && !hub.workspaces.some((w) => w.id === target.workspaceId))
    throw new Error("目标项目已移除，请取消后选择其他项目。");
  if (
    target.sessionId &&
    !hub.sessions.some(
      (s) => s.id === target.sessionId && !s.archivedAt && s.workspaceId === target.workspaceId,
    )
  )
    throw new Error("目标会话已归档或移除。请先恢复会话，或复制文本后取消。");
}
const composers = new Map<string, (text: string) => Promise<void>>();
export function registerVoiceComposer(
  target: VoiceTarget,
  submit: (text: string) => Promise<void>,
) {
  const key = composerDraftKey(target.workspaceId, target.sessionId);
  composers.set(key, submit);
  return () => {
    if (composers.get(key) === submit) composers.delete(key);
  };
}
export function matchesVoiceTarget(target: VoiceTarget) {
  const current = voice.state.target;
  return current?.sessionId === target.sessionId && current?.workspaceId === target.workspaceId;
}
let overlayHideTimer: ReturnType<typeof setTimeout> | undefined;
let voiceTiming:
  { id: string; phase: VoiceState["phase"]; started: number; stopping?: number } | undefined;
async function submitToLumo(text: string) {
  const messageId = voice.state.id;
  const submitted = performance.now();
  const run = {
    target: lumoVoiceTarget,
    baseline: new Set<string>(),
    sessions: new Set<string>(),
    request: text,
    messageId,
  };
  outputRun = run;
  publishOutput({
    target: run.target,
    status: "正在交给 Lumo 管家…",
    text: "",
    pending: true,
    autoSubmit: true,
  });
  try {
    const receipt = await sendLumoMessage(text, messageId);
    diagnostic("native_ok", "voice_submit", performance.now() - submitted);
    if (outputRun === run) {
      outputRun.target = { ...lumoVoiceTarget, sessionId: receipt.sessionId };
      refreshOutput();
    }
  } catch (error) {
    diagnostic("native_error", "voice_submit", performance.now() - submitted);
    if (outputRun === run) {
      outputRun = undefined;
      publishOutput(null);
    }
    throw error;
  }
}
export const voice = new VoiceController({
  start: async (id) => {
    if (!desktop) throw new Error("语音输入需要 Lumo 桌面应用及系统麦克风权限。");
    await call("voice_start", { id, language: useVoiceSettings.getState().settings.language });
  },
  stop: async (id, cancel) => {
    if (desktop) await call("voice_stop", { id, cancel });
  },
  read: (target) => {
    validTarget(target);
    return readVoiceDraft(target.workspaceId, target.sessionId);
  },
  write: (target, text) => {
    validTarget(target);
    writeVoiceDraft(target.workspaceId, target.sessionId, text);
  },
  send: async (target, text) => {
    if (voice.state.autoSubmit) return submitToLumo(text);
    validTarget(target);
    const key = composerDraftKey(target.workspaceId, target.sessionId);
    if (!composers.has(key)) {
      useHub.getState().update({
        activeWorkspace: target.workspaceId,
        activeSession: target.sessionId || "",
        page: "workbench",
      });
      for (let count = 0; count < 80 && !composers.has(key); count++)
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const submit = composers.get(key);
    if (!submit) throw new Error("目标输入框暂不可用，请打开原会话后重试。文字已保留。");
    const previous = outputRun;
    const previousOutput = useVoiceOutput.getState().output;
    if (voice.state.background) {
      const hub = useHub.getState();
      outputRun = {
        target: { ...target },
        request: text,
        baseline: new Set(
          hub.sessions
            .find((session) => session.id === target.sessionId)
            ?.messages.map((message) => message.id),
        ),
        sessions: new Set(hub.sessions.map((session) => session.id)),
      };
      publishOutput({ target, status: "正在提交消息…", text: "", pending: true });
    }
    try {
      await submit(text);
      refreshOutput();
    } catch (error) {
      outputRun = previous;
      publishOutput(previousOutput);
      throw error;
    }
    if (readVoiceDraft(target.workspaceId, target.sessionId).trim() === text)
      writeVoiceDraft(target.workspaceId, target.sessionId, "");
  },
  changed: (state) => {
    if (disposed) return;
    const now = performance.now();
    if (state.phase === "starting" && voiceTiming?.id !== state.id)
      voiceTiming = { id: state.id, phase: state.phase, started: now };
    if (voiceTiming?.id === state.id && voiceTiming.phase !== state.phase) {
      if (state.phase === "listening")
        diagnostic("native_ok", "voice_ready", now - voiceTiming.started);
      if (state.phase === "processing") voiceTiming.stopping = now;
      voiceTiming.phase = state.phase;
    }
    if (state.phase === "idle") voiceTiming = undefined;
    useVoice.setState({ state });
    if (desktop) {
      void emitTo("voice", "voice-state", overlayDismissed ? emptyVoice : state).catch(() => {});
      scheduleOverlayHide();
    }
  },
});
let initialization: Promise<void> | undefined;
let disposed = false;
const subscriptions = new Set<() => void>();
function retainSubscription(unsubscribe: () => void) {
  // A native listen() may finish after Vite has already replaced this module.
  if (disposed) unsubscribe();
  else subscriptions.add(unsubscribe);
}
function clearSubscriptions() {
  for (const unsubscribe of subscriptions) unsubscribe();
  subscriptions.clear();
}
function disposeVoice() {
  clearSubscriptions();
  outputRun = undefined;
  void voice.cancel();
  disposed = true;
  clearTimeout(overlayHideTimer);
}
if (import.meta.hot) {
  // Multiple importers can evaluate an update before React refresh completes.
  // Keep only one owner of the native listeners across those evaluations.
  import.meta.hot.data.disposeVoice?.();
  import.meta.hot.data.disposeVoice = disposeVoice;
  import.meta.hot.dispose(disposeVoice);
}
export function initVoice() {
  return (initialization ??= (async () => {
    retainSubscription(
      useHub.subscribe((state, previous) => {
        if (state.sessions !== previous.sessions) refreshOutput();
      }),
    );
    const draftUpdated = (event: Event) => {
      const target = voice.state.target;
      const detail = (event as CustomEvent<{ key: string; draft: { text: string } }>).detail;
      if (target && detail.key === composerDraftKey(target.workspaceId, target.sessionId))
        voice.syncDraft(target, detail.draft.text);
    };
    window.addEventListener("lumo:draft-updated", draftUpdated);
    retainSubscription(() => window.removeEventListener("lumo:draft-updated", draftUpdated));
    if (!desktop) return;
    retainSubscription(
      await listen<VoiceEvent>("voice-event", (event) => {
        if (disposed) return;
        const timing = voiceTiming;
        if (
          event.payload.id === timing?.id &&
          timing.phase === "processing" &&
          timing.stopping !== undefined &&
          ["final", "error"].includes(event.payload.kind)
        ) {
          diagnostic(
            event.payload.kind === "final" ? "native_ok" : "native_error",
            "voice_finalize",
            performance.now() - timing.stopping,
          );
          timing.stopping = undefined;
        }
        voice.receive(event.payload);
      }),
    );
    if (disposed) return;
    retainSubscription(
      await listen<string>("voice-action", (event) => {
        if (disposed) return;
        const action = event.payload;
        if (action === "sync") {
          void emitTo("voice", "voice-state", overlayDismissed ? emptyVoice : voice.state);
          void emitTo(
            "voice",
            "voice-output",
            overlayDismissed ? null : useVoiceOutput.getState().output,
          );
          return;
        }
        if (action === "toggle") {
          const recordShortcut = useAppShortcuts.getState().recording;
          if (recordShortcut) {
            recordShortcut(globalVoiceBinding);
            return;
          }
          if (["starting", "listening"].includes(voice.state.phase)) {
            void voice.stop();
            return;
          }
          if (voice.state.phase === "idle") void openVoice(lumoVoiceTarget, true);
          else if (!voice.state.autoSubmit && ["review", "error"].includes(voice.state.phase))
            void voice.cancel().then(() => openVoice(lumoVoiceTarget, true));
          else void revealOverlay().catch((error) => useHub.getState().notify(String(error)));
          return;
        }
        if (action === "stop") void voice.stop();
        if (action === "cancel") void closeVoice();
        if (action === "record") {
          const target = voice.state.target || useVoiceOutput.getState().output?.target;
          if (target)
            void voice.start(
              target,
              true,
              voice.state.autoSubmit || useVoiceOutput.getState().output?.autoSubmit,
            );
        }
        if (action === "open-session") {
          const output = useVoiceOutput.getState().output;
          const target = output?.target || voice.state.target;
          if (output?.autoSubmit || voice.state.autoSubmit) openLumo();
          else if (target)
            useHub.getState().update({
              activeSession: target.sessionId || "",
              activeWorkspace: target.workspaceId,
              page: "workbench",
            });
          void call("focus_main");
        }
        if (action === "send") void voice.requestSend();
        if (["settings:dictation", "settings:microphone", "settings:speech"].includes(action))
          void call("voice_open_settings", { section: action.slice(9) }).catch((e) =>
            useHub.getState().notify(String(e)),
          );
        if (action.startsWith("edit:")) {
          const target = useVoiceOutput.getState().output?.target;
          if (voice.state.phase === "idle" && target) voice.open(target);
          voice.edit(action.slice(5, 16005));
        }
      }),
    );
    if (disposed) return;
    if (useVoiceSettings.getState().settings.background)
      await setVoiceSettings({ background: true });
  })().catch((error) => {
    clearSubscriptions();
    initialization = undefined;
    throw error;
  }));
}
export async function startVoice(target: VoiceTarget, background = false) {
  await initVoice();
  if (["starting", "listening", "processing", "sending"].includes(voice.state.phase)) return;
  if (voice.state.phase !== "idle") await voice.cancel();
  if (background && desktop) {
    try {
      await revealOverlay();
    } catch (error) {
      useHub.getState().notify(String(error));
      return;
    }
  }
  await voice.start(target, background);
}

export async function openVoice(target: VoiceTarget, autoSubmit = false) {
  await initVoice();
  if (!["idle", "review", "error"].includes(voice.state.phase)) return;
  if (voice.state.phase === "idle") {
    if (autoSubmit) {
      outputRun = undefined;
      publishOutput(null);
    }
    voice.open(target, autoSubmit);
  } else target = voice.state.target || target;
  const id = voice.state.id;
  if (desktop) {
    try {
      await revealOverlay();
    } catch (error) {
      if (voice.state.id === id) await voice.cancel();
      useHub.getState().notify(String(error));
      return;
    }
  }
  // Escape or a newer invocation may have taken ownership while the window opened.
  if (voice.state.id === id && ["review", "error"].includes(voice.state.phase))
    await voice.start(target, true, voice.state.autoSubmit);
}
