// Production Swift -> production VoiceController -> real Lumo store. Only the
// microphone callbacks and native Agent IPC are synthetic; no real task runs.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const output = resolve(process.env.LUMO_VOICE_REPLAY_QA_OUTPUT || ".lumo/qa/voice-replay");
const result = spawnSync(
  "pnpm",
  ["--filter", "@lumo/desktop", "exec", "vitest", "run", "tests/voice-replay.test.ts"],
  {
    stdio: "inherit",
    env: { ...process.env, LUMO_VOICE_REPLAY_QA_OUTPUT: output },
  },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
console.log(`VOICE_REPLAY_QA_OUTPUT ${output}`);
