import { isVoiceSendCommand, type VoiceEvent } from "@lumo/protocol/voice-input";
export type SpeechResult = {
  isFinal: boolean;
  results: {
    transcript: string;
    segments: {
      startTimeMillis: number;
      endTimeMillis: number;
      segment: string;
      confidence?: number;
    }[];
  }[];
};
/** Interim results revise one span; finals commit it (including iOS 18 continuous results). */
export class SpeechTranscript {
  text = "";
  utterance = "";
  confirmed = false;
  private committed: string[] = [];
  constructor(private mode: "cumulative" | "segments") {}
  result(event: SpeechResult) {
    const result = event.results[0];
    if (!result) return;
    const text = result.transcript.trim();
    if (this.mode === "cumulative") {
      this.text = [...this.committed, text].filter(Boolean).join(" ");
      const segments = result.segments;
      let first = 0;
      for (let i = 1; i < segments.length; i++)
        if (segments[i].startTimeMillis - segments[i - 1].endTimeMillis >= 800) first = i;
      // Timing is required for a command embedded in the cumulative iOS transcript.
      this.utterance =
        first > 0
          ? segments
              .slice(first)
              .map((s) => s.segment)
              .join("")
          : text;
    } else {
      this.text = [...this.committed, text].filter(Boolean).join(" ");
      this.utterance = text;
    }
    if (event.isFinal && text) this.committed.push(text);
    this.confirmed = event.isFinal;
  }
  command() {
    return isVoiceSendCommand(this.utterance);
  }
  final(id: string): VoiceEvent {
    return {
      id,
      kind: "final",
      text: this.text,
      utterance: this.utterance,
      confirmed: this.confirmed,
    };
  }
}
