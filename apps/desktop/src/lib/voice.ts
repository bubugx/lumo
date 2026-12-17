import { create } from "zustand";
import { isReducedMotion } from "@lumo/ui/motion";
import { VOICE_HIDE_DELAY_MS } from "./voice-motion";
import { emitTo, listen } from "@tauri-apps/api/event";
import { call, desktop } from "./bridge";
import { useHub } from "./store";
import { composerDraftKey, readVoiceDraft, writeVoiceDraft } from "./composer-draft";
import {
  emptyVoice,
  VoiceController,
  type VoiceEvent,
  type VoiceState,
  type VoiceTarget,
} from "./voice-controller";

export const voiceShortcut = /Mac/.test(navigator.platform) ? "⌘ ⇧ Space" : "Ctrl + Shift + Space";
export const useVoice = create<{ state: VoiceState }>(() => ({ state: { ...emptyVoice } }));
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
  if (!hub.workspaces.some((w) => w.id === target.workspaceId))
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
    await submit(text);
    if (readVoiceDraft(target.workspaceId, target.sessionId).trim() === text)
      writeVoiceDraft(target.workspaceId, target.sessionId, "");
  },
  changed: (state) => {
    clearTimeout(overlayHideTimer);
    useVoice.setState({ state });
    if (desktop) {
      void emitTo("voice", "voice-state", state).catch(() => {});
      if (state.phase === "idle")
        overlayHideTimer = setTimeout(
          () => {
            if (voice.state.phase === "idle")
              void call("voice_overlay", { visible: false }).catch(() => {});
          },
          isReducedMotion() ? 0 : VOICE_HIDE_DELAY_MS,
        );
    }
  },
});
let initialization: Promise<void> | undefined;
export function initVoice() {
  return (initialization ??= (async () => {
    window.addEventListener("lumo:draft-updated", (event) => {
      const target = voice.state.target;
      const detail = (event as CustomEvent<{ key: string; draft: { text: string } }>).detail;
      if (target && detail.key === composerDraftKey(target.workspaceId, target.sessionId))
        voice.syncDraft(target, detail.draft.text);
    });
    if (!desktop) return;
    await listen<VoiceEvent>("voice-event", (event) => voice.receive(event.payload));
    await listen<string>("voice-action", (event) => {
      const action = event.payload;
      if (action === "sync") {
        void emitTo("voice", "voice-state", voice.state);
        return;
      }
      if (action === "toggle") {
        if (["starting", "listening"].includes(voice.state.phase)) {
          void voice.stop();
          return;
        }
        if (voice.state.phase !== "idle") {
          void call("voice_overlay", { visible: true });
          return;
        }
        const hub = useHub.getState();
        const session = hub.sessions.find((s) => s.id === hub.activeSession && !s.archivedAt);
        if (!session) {
          hub.notify("请先打开一个会话，再使用后台语音输入。");
          void call("focus_main");
          return;
        }
        void openVoice({
          sessionId: session.id,
          workspaceId: session.workspaceId,
          name: session.name || "当前会话",
        });
      }
      if (action === "stop") void voice.stop();
      if (action === "cancel") void voice.cancel();
      if (action === "record" && voice.state.target) void voice.start(voice.state.target, true);
      if (action === "send") void voice.requestSend();
      if (action.startsWith("edit:")) voice.edit(action.slice(5, 16005));
    });
    if (useVoiceSettings.getState().settings.background)
      await setVoiceSettings({ background: true });
  })());
}
export async function startVoice(target: VoiceTarget, background = false) {
  await initVoice();
  if (voice.state.phase !== "idle") return;
  if (background && desktop) {
    try {
      await call("voice_overlay", { visible: true });
    } catch (error) {
      useHub.getState().notify(String(error));
      return;
    }
  }
  await voice.start(target, background);
}

export async function openVoice(target: VoiceTarget) {
  await initVoice();
  if (voice.state.phase !== "idle") return;
  voice.open(target);
  if (desktop) {
    try {
      await call("voice_overlay", { visible: true });
    } catch (error) {
      await voice.cancel();
      useHub.getState().notify(String(error));
    }
  }
}
