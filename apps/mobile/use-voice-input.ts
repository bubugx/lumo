import { localize } from "./mobile-copy";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import * as Crypto from "expo-crypto";
import { VoiceController, emptyVoice, type VoiceState } from "@lumo/protocol/voice-input";
import { MobileSpeechTransport, type SpeechModule } from "./speech-transport";
import { warn } from "./mobile-theme";
let speechModule: Promise<SpeechModule> | undefined;
function loadSpeech() {
  return (speechModule ??= import("expo-speech-recognition")
    .then(
      ({ ExpoSpeechRecognitionModule }) => ExpoSpeechRecognitionModule as unknown as SpeechModule,
    )
    .catch(() => {
      speechModule = undefined;
      throw Error(
        localize(
          "当前客户端尚未包含语音组件，请安装新版 Lumo；也可以使用系统键盘听写。",
          "This version does not include dictation. Update Lumo or use the system keyboard's dictation.",
        ),
      );
    }));
}
export function useVoiceInput(options: {
  owner: string;
  enabled: boolean;
  text: string;
  setText: (text: string) => void;
  send: (text: string) => Promise<boolean>;
  language?: string;
}) {
  const current = useRef(options);
  current.current = options;
  const [state, setState] = useState<VoiceState>({ ...emptyVoice });
  const mounted = useRef(true);
  const controller = useRef<VoiceController | null>(null);
  const text = useRef(options.text);
  text.current = options.text;
  if (!controller.current) {
    const check = (owner: string) => {
      if (!current.current.enabled || current.current.owner !== owner)
        throw Error(
          localize(
            "当前会话已切换，本次语音已停止。",
            "The conversation changed. Dictation has stopped.",
          ),
        );
    };
    const voice = new VoiceController(
      {
        start: async (id) => speech.start(id, current.current.language || "zh-CN"),
        stop: (id, cancel) => speech.stop(id, cancel),
        read: (target) => {
          check(target.workspaceId);
          return text.current;
        },
        write: (target, value) => {
          check(target.workspaceId);
          text.current = value;
          current.current.setText(value);
        },
        send: async (target, value) => {
          check(target.workspaceId);
          const accepted = await current.current.send(value);
          if (!accepted)
            throw Error(
              localize(
                "电脑尚未接受消息，文字已保留，请检查连接后重试。",
                "The computer has yet to accept the message. Your text is saved. Check the connection and retry.",
              ),
            );
        },
        changed: (value) => {
          if (mounted.current) setState(value);
        },
      },
      () => Crypto.randomUUID(),
    );
    const speech = new MobileSpeechTransport(
      loadSpeech,
      Platform.OS === "ios" ? "cumulative" : "segments",
      (event) => voice.receive(event),
    );
    controller.current = voice;
  }
  const voice = controller.current;
  useLayoutEffect(() => {
    void voice.cancel();
  }, [options.owner, options.enabled, voice]);
  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background" || (next === "inactive" && voice.state.phase !== "starting"))
        void voice.cancel();
    });
    const stop = () => {
      void voice.cancel();
    };
    const visibility = () => {
      if (document.hidden) stop();
    };
    if (Platform.OS === "web") {
      window.addEventListener("pagehide", stop);
      document.addEventListener("visibilitychange", visibility);
    }
    return () => {
      mounted.current = false;
      subscription.remove();
      if (Platform.OS === "web") {
        window.removeEventListener("pagehide", stop);
        document.removeEventListener("visibilitychange", visibility);
      }
      void voice.cancel();
    };
  }, [voice]);
  useEffect(() => {
    if (state.phase !== "error") return;
    warn(
      (
        state.error ||
        localize("语音输入中断，文字已保留。", "Dictation was interrupted. Your text is saved.")
      ).replace(/^Error:\s*/, ""),
    );
    void voice.cancel();
  }, [state.phase, state.error, voice]);
  const recording = ["starting", "listening"].includes(state.phase);
  const pending = ["processing", "sending"].includes(state.phase);
  return {
    state,
    recording,
    pending,
    toggle: () => {
      if (recording) void voice.stop();
      else if (!pending && current.current.enabled)
        void voice.start({
          workspaceId: current.current.owner,
          name: localize("移动会话", "Mobile conversation"),
        });
    },
    send: () => {
      if (["starting", "listening", "processing"].includes(voice.state.phase))
        void voice.requestSend();
      else void current.current.send(text.current);
    },
    cancel: () => voice.cancel(),
  };
}
