import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText, uid } from "./bridge";
import { useHub } from "./store";
import { diagnostic } from "./diagnostics";
import { openSearchTarget } from "./search-navigation";
import {
  resolveSkydiveExecution,
  skydiveDirectId,
  skydiveDirectProfiles,
  skydiveEnabled,
  useSkydiveSelection,
} from "./skydive-settings";
import { finishSkydiveTiming, skydiveStage, startSkydiveTiming } from "./skydive-timing";
import {
  emptyVoice,
  VoiceController,
  type VoiceEvent,
  type VoiceState,
  type VoiceTarget,
} from "./voice-controller";

export const useVoice = create<{ state: VoiceState }>(() => ({ state: { ...emptyVoice } }));
export const useSkydiveWarm = create<{ status: "idle" | "warming" | "ready" }>(() => ({
  status: "idle",
}));
let skydive:
  | {
      state: VoiceState;
      sessionId: string;
      selection: Awaited<ReturnType<typeof resolveSkydiveExecution>>["selection"];
      started: number;
      sequence: number;
      sessionReady?: Promise<void>;
      admission?: Promise<void>;
    }
  | undefined;
export async function closeVoice() {
  const capture = skydive;
  if (!capture) return;
  skydive = undefined;
  useSkydiveWarm.setState({ status: "idle" });
  useVoice.setState({ state: emptyVoice });
  const id = capture.state.id;
  await Promise.allSettled([
    ...(capture.selection.agentId === skydiveDirectId
      ? []
      : [call("skydive_release_prewarm", { sessionId: capture.sessionId })]),
    ...(id ? [call("voice_stop", { id, cancel: true })] : []),
  ]);
}

type VoiceLanguage = "zh-CN" | "en-US";
const languageKey = "lumo.voice";
function readLanguage(): VoiceLanguage {
  try {
    return JSON.parse(localStorage.getItem(languageKey) || "null")?.language === "en-US"
      ? "en-US"
      : "zh-CN";
  } catch {
    return "zh-CN";
  }
}
export const useVoiceLanguage = create<{ language: VoiceLanguage }>(() => ({
  language: readLanguage(),
}));
export function setVoiceLanguage(language: VoiceLanguage) {
  localStorage.setItem(languageKey, JSON.stringify({ language }));
  useVoiceLanguage.setState({ language });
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
export type VoiceComposer = {
  read: () => string;
  write: (text: string) => void;
  submit: (text: string) => Promise<void>;
};
const composers = new Map<string, VoiceComposer>();
export function registerVoiceComposer(id: string, composer: VoiceComposer) {
  composers.set(id, composer);
  return () => {
    if (composers.get(id) !== composer) return;
    composers.delete(id);
    if (matchesVoiceTarget(id)) void voice.cancel();
  };
}
function voiceComposer(target: VoiceTarget) {
  const composer = target.composerId && composers.get(target.composerId);
  if (!composer) throw new Error("语音输入框已关闭。已转写的文字保留在原草稿中。");
  return composer;
}
export function matchesVoiceTarget(id: string) {
  return voice.state.target?.composerId === id;
}
let voiceTiming:
  { id: string; phase: VoiceState["phase"]; started: number; stopping?: number } | undefined;

function updateSkydive(patch: Partial<VoiceState>) {
  if (!skydive) return;
  skydive.state = { ...skydive.state, ...patch };
  useVoice.setState({ state: skydive.state });
}

async function startSkydiveMicrophone() {
  if (!skydive) return;
  const id = uid();
  skydive.started = performance.now();
  skydive.sequence = 0;
  updateSkydive({ id, phase: "starting", level: 0, error: undefined, startedAt: Date.now() });
  try {
    await call("voice_start", {
      id,
      continuous: true,
      language: useVoiceLanguage.getState().language,
    });
    if (skydive?.state.id !== id || ["review", "error"].includes(skydive.state.phase))
      await call("voice_stop", { id, cancel: true });
  } catch (error) {
    if (skydive?.state.id === id && skydive.state.phase === "starting")
      updateSkydive({ phase: "error", error: errorText(error) });
  }
}

export async function openSkydive() {
  const opened = performance.now();
  try {
    await initVoice();
    if (skydive) return;
    if (voice.state.phase !== "idle") throw new Error("请先结束当前语音输入。");
    const hub = useHub.getState();
    if (!desktop || !/Mac/.test(navigator.platform) || !skydiveEnabled(hub)) return;
    const saved = useSkydiveSelection.getState().selection;
    if (saved.direct && !skydiveDirectProfiles(hub.profiles).length) {
      openSearchTarget({ kind: "settings", target: { tab: "models" } });
      hub.notify("添加支持工具调用的 API 模型后，请回到 Skydive 设置选择该模型。");
      return;
    }
    const agent = await resolveSkydiveExecution(hub, saved);
    if (skydive || voice.state.phase !== "idle" || !skydiveEnabled(useHub.getState())) return;
    const { selection } = agent;
    const sessionId = uid();
    const capture = (skydive = {
      state: {
        ...emptyVoice,
        continuous: true,
        target: { workspaceId: "", name: agent.name },
      },
      sessionId,
      selection,
      started: opened,
      sequence: 0,
    });
    const microphone = startSkydiveMicrophone();
    skydive.started = opened;
    if (agent.protocol === "codex") {
      useSkydiveWarm.setState({ status: "warming" });
      void call<boolean>("skydive_prewarm", { sessionId, ...selection })
        .then((ready) => {
          if (skydive !== capture) return;
          useSkydiveWarm.setState({ status: ready ? "ready" : "idle" });
          if (ready) diagnostic("native_ok", "skydive_prewarm_ready", performance.now() - opened);
        })
        .catch(() => {
          if (skydive !== capture) return;
          useSkydiveWarm.setState({ status: "idle" });
          diagnostic("native_error", "skydive_prewarm_ready", performance.now() - opened);
        });
    }
    await microphone;
  } catch (error) {
    useHub.getState().notify(errorText(error));
  }
}

export function skydiveAction(action: "pause" | "record" | "send" | "edit", text?: string) {
  if (!skydive) return;
  const { phase, id } = skydive.state;
  const recording = ["starting", "listening", "processing"].includes(phase);
  if (action === "record" && !recording && !skydive.state.text.trim()) {
    void startSkydiveMicrophone();
  } else if (action === "pause" || action === "edit" || action === "send") {
    const value = (text ?? skydive.state.text).slice(0, 16000);
    if (action === "send" && !value.trim()) return;
    updateSkydive({
      phase: "review",
      error: undefined,
      text: action === "send" ? "" : value,
      level: 0,
    });
    if (recording) void call("voice_stop", { id, cancel: true }).catch(() => {});
    if (action === "send") enqueueSkydive(value, performance.now());
  }
}

function enqueueSkydive(text: string, started: number) {
  const capture = skydive;
  if (!capture || !text.trim()) return;
  const prior = capture.admission;
  let release!: () => void;
  const admission = new Promise<void>((resolve) => {
    release = resolve;
  });
  capture.admission = admission;
  updateSkydive({ submitting: true });
  const admitted = () => {
    release();
    if (capture.admission !== admission) return;
    capture.admission = undefined;
    if (skydive === capture) updateSkydive({ submitting: false });
  };
  const submit = async () => {
    try {
      if (skydive === capture) await submitSkydive(text, started, admitted);
    } finally {
      admitted();
    }
  };
  void (prior ? prior.then(submit) : submit());
}

async function submitSkydive(text: string, started: number, admitted: () => void) {
  const capture = skydive;
  if (!capture || !text.trim()) return;
  const messageId = uid();
  let accepted = false;
  startSkydiveTiming(messageId, started);
  try {
    const hub = useHub.getState();
    if (!skydiveEnabled(hub)) throw new Error("Skydive 已停用。");
    let target = capture.state.target!;
    if (!target.sessionId) {
      const session = hub.newSession("single", "", {
        activate: false,
        id: capture.sessionId,
        skydive: true,
      });
      if (!session) throw new Error("无法创建 Skydive 会话。");
      const name = `Skydive · ${target.name}`;
      hub.update({
        sessions: useHub
          .getState()
          .sessions.map((entry) =>
            entry.id === session.id
              ? { ...entry, ...capture.selection, name, renamed: true }
              : entry,
          ),
      });
      target = { ...target, sessionId: session.id, name };
      updateSkydive({ target });
    }
    // Register the session before handing even the first utterance to the
    // durable queue. The scheduler then owns ordering across every turn.
    await (capture.sessionReady ??= hub.save().catch((error) => {
      capture.sessionReady = undefined;
      throw error;
    }));
    if (skydive !== capture) {
      finishSkydiveTiming(messageId);
      return;
    }
    if (!skydiveEnabled(useHub.getState())) throw new Error("Skydive 已停用。");
    validTarget(target);
    skydiveStage(messageId, "session_ready");
    await hub.send(text, [], {
      sessionId: target.sessionId,
      clientMessageId: messageId,
      enqueue: true,
      onAccepted: () => {
        accepted = true;
        skydiveStage(messageId, "accepted");
        admitted();
      },
    });
    if (!accepted) throw new Error("指令尚未提交，请检查会话后重试。");
  } catch (error) {
    skydiveStage(messageId, "submit_failed", "native_error");
    finishSkydiveTiming(messageId);
    if (skydive !== capture) return;
    if (capture.state.text.trim()) {
      useHub.getState().notify(`Skydive 指令提交失败：${errorText(error)}\n${text}`);
      return;
    }
    const id = capture.state.id;
    updateSkydive({ phase: "error", text, level: 0, error: errorText(error) });
    await call("voice_stop", { id, cancel: true }).catch(() => {});
  }
}

function receiveSkydive(event: VoiceEvent) {
  if (
    !skydive ||
    event.id !== skydive.state.id ||
    !["starting", "listening", "processing"].includes(skydive.state.phase)
  )
    return;
  if (event.kind === "ready" && skydive.state.phase === "starting") {
    diagnostic("native_ok", "skydive_mic_ready", performance.now() - skydive.started);
    updateSkydive({ phase: "listening" });
  } else if (event.kind === "partial") {
    updateSkydive({ text: event.text || "" });
  } else if (event.kind === "level") {
    updateSkydive({ level: Math.max(0, Math.min(1, event.level || 0)) });
  } else if (event.kind === "endpoint") {
    updateSkydive({ phase: "processing" });
  } else if (
    event.kind === "segment" &&
    event.confirmed &&
    event.text?.trim() &&
    Number.isSafeInteger(event.sequence) &&
    event.sequence! > skydive.sequence
  ) {
    skydive.sequence = event.sequence!;
    const now = performance.now();
    if (Number.isFinite(event.endpointMs))
      diagnostic("native_ok", "skydive_endpoint", event.endpointMs);
    if (Number.isFinite(event.finalizeMs))
      diagnostic("native_ok", "skydive_finalize", event.finalizeMs);
    updateSkydive({ phase: "listening", text: "" });
    enqueueSkydive(event.text, now);
  } else if (event.kind === "final" || event.kind === "error") {
    updateSkydive({
      phase: "error",
      level: 0,
      text: event.kind === "final" ? event.text || "" : skydive.state.text,
      error: event.kind === "error" ? event.text : "转写未确认。检查文字后可手动发送。",
    });
  }
}
export const voice = new VoiceController({
  start: async (id) => {
    if (!desktop) throw new Error("语音输入需要 Lumo 桌面应用及系统麦克风权限。");
    await call("voice_start", { id, language: useVoiceLanguage.getState().language });
  },
  stop: async (id, cancel) => {
    if (desktop) await call("voice_stop", { id, cancel });
  },
  read: (target) => voiceComposer(target).read(),
  write: (target, text) => voiceComposer(target).write(text),
  send: (target, text) => voiceComposer(target).submit(text),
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
  if (skydive) void closeVoice();
  else void voice.cancel();
  disposed = true;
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
        if (
          state.plugins !== previous.plugins &&
          skydiveEnabled(previous) &&
          !skydiveEnabled(state)
        ) {
          if (skydive) void closeVoice();
          for (const session of state.sessions) {
            if (session.skydive && ["thinking", "approval"].includes(session.status))
              void state.stop(session.id).catch((error) => state.notify(errorText(error)));
          }
        }
      }),
    );
    if (!desktop) return;
    retainSubscription(
      await listen<VoiceEvent>("voice-event", (event) => {
        if (disposed) return;
        if (event.payload.id === skydive?.state.id) {
          receiveSkydive(event.payload);
          return;
        }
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
  })().catch((error) => {
    clearSubscriptions();
    initialization = undefined;
    throw error;
  }));
}
export async function startVoice(id: string) {
  await initVoice();
  if (disposed || skydive || !composers.has(id) || voice.state.phase !== "idle") return;
  await voice.start({ workspaceId: "", name: "", composerId: id });
}
