import type { SkydiveIssue } from "./skydive-history";
import type { VoiceState } from "./voice-controller";

export type SkydiveWindowState = Pick<
  VoiceState,
  "phase" | "text" | "level" | "error" | "submitting"
> & {
  active: boolean;
  execution: { label: string; issue?: SkydiveIssue };
  running: boolean;
};

export type SkydiveWindowAction =
  | { kind: "ready" | "close" | "history" | "stop" | "pause" | "record" }
  | { kind: "send"; text: string }
  | { kind: "voice_settings" | "permission_settings"; section: string };
