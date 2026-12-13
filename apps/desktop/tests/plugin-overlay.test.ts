import { expect, it, vi } from "vitest";
import { preparePluginOverlay, registerPluginOverlay } from "../src/lib/plugins/overlay";

it("waits for current native pixels before opening, tolerates a failed capture, and unregisters hidden pages", async () => {
  let release!: () => void;
  const current = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const unavailable = vi.fn(async () => {
    throw new Error("view closed");
  });
  const removeCurrent = registerPluginOverlay(current);
  const removeUnavailable = registerPluginOverlay(unavailable);
  try {
    let ready = false;
    const opening = preparePluginOverlay().then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(ready).toBe(false);
    expect(unavailable).toHaveBeenCalledOnce();
    release();
    await opening;
    expect(ready).toBe(true);
  } finally {
    removeCurrent();
    removeUnavailable();
  }
  await preparePluginOverlay();
  expect(current).toHaveBeenCalledOnce();
  expect(unavailable).toHaveBeenCalledOnce();
});
