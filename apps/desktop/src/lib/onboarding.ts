import { create } from "zustand";
import { call, desktop, errorText } from "./bridge";
import { t } from "./i18n";
import type { LaunchSelection } from "./launch-selection";

const marker = "lumo.onboarding.v1";
const progressKey = "lumo.onboarding.progress.v1";

export interface OnboardingProgress {
  version: 1;
  step: "connect" | "task" | "done";
  startedAt?: number;
  dismissed?: boolean;
  selection?: LaunchSelection;
  sampleSessionId?: string;
  sampleRunId?: string;
  samplePath?: string;
  firstSuccessAt?: number;
  sampleCompletedAt?: number;
  artifactOpenedAt?: number;
}
const emptyProgress = (): OnboardingProgress => ({ version: 1, step: "connect" });
export const useOnboarding = create<{
  progress: OnboardingProgress;
  loaded: boolean;
  error: string;
}>(() => ({ progress: emptyProgress(), loaded: false, error: "" }));
let loading: Promise<void> | undefined;
let saving = Promise.resolve();

export function loadOnboardingProgress() {
  if (useOnboarding.getState().loaded) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    try {
      const progress = desktop
        ? await call<OnboardingProgress | null>("load_onboarding_progress")
        : (JSON.parse(localStorage.getItem(progressKey) || "null") as OnboardingProgress | null);
      if (
        progress &&
        (progress.version !== 1 || !["connect", "task", "done"].includes(progress.step))
      )
        throw Error(
          t(
            "引导记录版本或步骤无效，请重新开始设置。",
            "The saved setup progress is invalid. Start setup again.",
          ),
        );
      useOnboarding.setState({ loaded: true, progress: progress || emptyProgress(), error: "" });
    } catch (error) {
      useOnboarding.setState({ loaded: true, error: errorText(error) });
    }
  })().finally(() => {
    loading = undefined;
  });
  return loading;
}

/** Serialize durable writes; reserving a sample session must finish before sending. */
export function saveOnboardingProgress(patch: Partial<OnboardingProgress>) {
  const nextWrite = saving
    .catch(() => {})
    .then(async () => {
      await loadOnboardingProgress();
      const progress: OnboardingProgress = {
        ...useOnboarding.getState().progress,
        ...patch,
        version: 1,
      };
      try {
        if (desktop) await call("save_onboarding_progress", { progress });
        else localStorage.setItem(progressKey, JSON.stringify(progress));
        useOnboarding.setState({ progress, error: "" });
      } catch (error) {
        useOnboarding.setState({ error: errorText(error) });
        throw error;
      }
    });
  saving = nextWrite;
  return nextWrite;
}

export async function prepareOnboarding(): Promise<boolean> {
  let legacyComplete = false;
  try {
    legacyComplete = !!localStorage.getItem(marker);
  } catch {
    /* Native data remains authoritative. */
  }
  if (desktop) {
    return call<boolean>("claim_onboarding", { legacyComplete });
  }
  // Browser preview uses the same once-on-first-open semantics where storage is available.
  if (legacyComplete) return false;
  try {
    localStorage.setItem(marker, "seen");
    return true;
  } catch {
    return false;
  }
}
