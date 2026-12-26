import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { Button } from "@lumo/ui";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { skydiveVoiceEnabled } from "../lib/skydive-settings";
import { skydiveStatus } from "../lib/skydive-history";
import { preparePluginOverlay } from "../lib/plugins/overlay";
import { closeVoice, openSkydive, skydiveAction, useVoice } from "../lib/voice";
import { SkydiveHistory } from "./SkydiveHistory";
import { Tooltip } from "./Tooltip";
import { SkydiveMark } from "./SkydiveMark";
import type { SkydiveWindowAction, SkydiveWindowState } from "../lib/skydive-window";
import "../skydive-dock.less";

const supported = desktop && /Mac/.test(navigator.platform);

export function SkydiveLauncher() {
  const available = useHub((hub) => hub.ready && skydiveVoiceEnabled(hub));
  const active = useVoice((voice) => voice.state.continuous === true);
  if (!available || !supported) return null;
  const label = active
    ? translate("收起 Skydive", "Collapse Skydive")
    : translate("打开 Skydive", "Open SkyDive");
  return (
    <Tooltip label={label} side="right">
      <Button
        id="skydive-launcher"
        type="button"
        className="skydive-launcher"
        aria-label={label}
        aria-expanded={active}
        onClick={() => void (active ? closeVoice() : openSkydive())}
      >
        <SkydiveMark />
      </Button>
    </Tooltip>
  );
}

function publishWindow() {
  const { continuous, phase, text, level, error, target, submitting } = useVoice.getState().state;
  const session = useHub.getState().sessions.find((entry) => entry.id === target?.sessionId);
  const state: SkydiveWindowState = {
    active: continuous === true,
    phase,
    text,
    level,
    error,
    submitting,
    execution: skydiveStatus(session),
    running: session?.status === "thinking" || session?.status === "approval",
  };
  void emitTo("skydive", "skydive-window-state", state).catch(() => {});
}

export function SkydiveDock() {
  const [history, setHistory] = useState(false);
  useEffect(() => {
    if (!supported) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    let visibility = Promise.resolve();
    const toggle = (visible: boolean) => {
      visibility = visibility
        .then(async () => {
          if (disposed) return;
          await call("skydive_window_visible", { visible });
          if (visible) publishWindow();
        })
        .catch((error) => {
          if (!disposed && useVoice.getState().state.continuous) {
            void closeVoice();
            useHub.getState().notify(errorText(error));
          }
        });
    };
    const action = async (payload: SkydiveWindowAction) => {
      const state = useVoice.getState().state;
      if (payload.kind === "ready") return publishWindow();
      if (!state.continuous) return;
      switch (payload.kind) {
        case "close":
          await closeVoice();
          break;
        case "history":
          skydiveAction("pause");
          await preparePluginOverlay();
          if (useVoice.getState().state.continuous) {
            setHistory(true);
            await call("focus_main");
          }
          break;
        case "stop":
          if (state.target?.sessionId) await useHub.getState().stop(state.target.sessionId);
          break;
        case "pause":
        case "record":
          skydiveAction(payload.kind);
          break;
        case "send":
          skydiveAction("send", payload.text);
          break;
        case "voice_settings":
          await call("voice_open_settings", { section: payload.section });
          break;
        case "permission_settings":
          skydiveAction("pause");
          await call("skydive_open_permission_settings", { section: payload.section });
          break;
      }
    };
    void listen<SkydiveWindowAction>("skydive-window-action", ({ payload }) => {
      void action(payload).catch((error) => useHub.getState().notify(errorText(error)));
    })
      .then((off) => {
        if (disposed) return off();
        unsubscribe = off;
        if (useVoice.getState().state.continuous) toggle(true);
      })
      .catch((error) => useHub.getState().notify(errorText(error)));
    const offVoice = useVoice.subscribe(({ state }, { state: previous }) => {
      if (state.continuous !== previous.continuous) {
        toggle(state.continuous === true);
        if (!state.continuous) setHistory(false);
      }
      if (state.continuous || previous.continuous) publishWindow();
    });
    const offHub = useHub.subscribe((state, previous) => {
      if (state.sessions !== previous.sessions && useVoice.getState().state.continuous)
        publishWindow();
    });
    return () => {
      disposed = true;
      unsubscribe?.();
      offVoice();
      offHub();
    };
  }, []);
  return history && <SkydiveHistory onClose={() => setHistory(false)} />;
}
