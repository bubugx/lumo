import { diagnostic } from "./diagnostics";

export type StartupTiming = {
  phase: string;
  startMs: number;
  durationMs: number;
};
const timings: StartupTiming[] = [];
/** Timings contain phase names and durations only, never workspace/user data. */
export function startupPhase(phase: string, startMs = 0): void {
  const durationMs = performance.now() - startMs;
  timings.push({ phase, startMs, durationMs });
  performance.measure(`lumo:${phase}`, {
    start: startMs,
    duration: durationMs,
  });
  diagnostic("native_ok", `startup_${phase}`, durationMs);
}
export function startupTimings(): readonly StartupTiming[] {
  return timings.slice();
}
