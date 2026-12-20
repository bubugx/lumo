import { call, desktop } from "./bridge";

const marker = "lumo.onboarding.v1";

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
