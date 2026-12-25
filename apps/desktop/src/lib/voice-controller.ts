export * from "@lumo/protocol/voice-input";
import type {
  VoiceEvent as DictationEvent,
  VoiceState as DictationState,
} from "@lumo/protocol/voice-input";

export type VoiceState = DictationState & { continuous?: boolean; submitting?: boolean };
export type VoiceEvent = DictationEvent & {
  sequence?: number;
  endpointMs?: number;
  finalizeMs?: number;
};
