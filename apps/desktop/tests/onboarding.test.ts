import { afterEach, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ desktop: true, call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  ...bridge,
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

it("keeps legacy users unstarted without manufacturing a successful task", async () => {
  bridge.call.mockResolvedValue(null);
  const { loadOnboardingProgress, useOnboarding } = await import("../src/lib/onboarding");
  await loadOnboardingProgress();
  expect(useOnboarding.getState()).toMatchObject({
    loaded: true,
    progress: { version: 1, step: "connect" },
  });
  expect(useOnboarding.getState().progress.startedAt).toBeUndefined();
  expect(useOnboarding.getState().progress.firstSuccessAt).toBeUndefined();
});

it("serializes progress changes so a dismiss cannot erase the sample reservation", async () => {
  let finish: (() => void) | undefined;
  const writes: unknown[] = [];
  bridge.call.mockImplementation(async (command: string, args?: { progress: unknown }) => {
    if (command === "load_onboarding_progress") return null;
    writes.push(args?.progress);
    if (writes.length === 1)
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
  });
  const { loadOnboardingProgress, saveOnboardingProgress, useOnboarding } =
    await import("../src/lib/onboarding");
  await loadOnboardingProgress();
  const reserved = saveOnboardingProgress({ startedAt: 1, sampleSessionId: "sample" });
  const dismissed = saveOnboardingProgress({ dismissed: true });
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  finish!();
  await Promise.all([reserved, dismissed]);
  expect(writes[1]).toMatchObject({ sampleSessionId: "sample", dismissed: true });
  expect(useOnboarding.getState().progress.sampleSessionId).toBe("sample");
});

it("does not advance progress when durable storage fails and allows a later retry", async () => {
  bridge.call.mockResolvedValue(null);
  const { loadOnboardingProgress, saveOnboardingProgress, useOnboarding } =
    await import("../src/lib/onboarding");
  await loadOnboardingProgress();
  bridge.call.mockRejectedValueOnce(Error("disk unavailable"));
  await expect(saveOnboardingProgress({ sampleSessionId: "unsaved" })).rejects.toThrow(
    "disk unavailable",
  );
  expect(useOnboarding.getState().progress.sampleSessionId).toBeUndefined();
  bridge.call.mockResolvedValue(undefined);
  await saveOnboardingProgress({ sampleSessionId: "saved" });
  expect(useOnboarding.getState().progress.sampleSessionId).toBe("saved");
});

it("reports damaged progress instead of pretending the user has completed setup", async () => {
  bridge.call.mockRejectedValue(Error("引导记录无法读取"));
  const { loadOnboardingProgress, useOnboarding } = await import("../src/lib/onboarding");
  await loadOnboardingProgress();
  expect(useOnboarding.getState()).toMatchObject({ loaded: true, error: "引导记录无法读取" });
  expect(useOnboarding.getState().progress.firstSuccessAt).toBeUndefined();
});
