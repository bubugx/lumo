import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mock.call }));
import { artifactInventory, cachedArtifactInventory } from "../src/lib/artifact-inventory";

afterEach(() => vi.useRealTimers());
it("keeps verified cards visible on remount and during expired inventory refresh", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const query = {
    cwd: "/project",
    sessionId: "inventory-cache",
    runId: "run",
    paths: ["report.md"],
  };
  const original = [{ path: "report.md" }];
  mock.call.mockResolvedValueOnce(original);
  expect(cachedArtifactInventory(query)).toBeUndefined();
  await artifactInventory(query);
  expect(cachedArtifactInventory(query)).toBe(original);
  await artifactInventory(query);
  expect(mock.call).toHaveBeenCalledTimes(1);
  vi.setSystemTime(32000);
  expect(cachedArtifactInventory(query)).toBe(original);
  expect(cachedArtifactInventory(query, true)).toBeUndefined();
  let finish!: (entries: { path: string }[]) => void;
  mock.call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const refresh = artifactInventory(query);
  expect(cachedArtifactInventory(query)).toBe(original);
  const updated = [{ path: "report.md" }, { path: "summary.md" }];
  finish(updated);
  await refresh;
  expect(cachedArtifactInventory(query, true)).toBe(updated);
});
