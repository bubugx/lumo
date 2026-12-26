import { useId, useLayoutEffect, useRef } from "react";
import { matchesVoiceTarget, registerVoiceComposer, voice, type VoiceComposer } from "./voice";

export function useComposerVoice(draftKey: string, available: boolean, composer: VoiceComposer) {
  const instance = useId();
  const id = JSON.stringify([instance, draftKey]);
  const current = useRef(composer);
  useLayoutEffect(() => {
    current.current = composer;
  });
  useLayoutEffect(() => {
    if (!available) return;
    return registerVoiceComposer(id, {
      read: () => current.current.read(),
      write: (text) => current.current.write(text),
      submit: (text) => current.current.submit(text),
    });
  }, [id, available]);

  return {
    id,
    sendIfRecording() {
      if (
        !matchesVoiceTarget(id) ||
        !["starting", "listening", "processing", "sending"].includes(voice.state.phase)
      )
        return false;
      if (voice.state.phase !== "sending") void voice.requestSend();
      return true;
    },
  };
}
