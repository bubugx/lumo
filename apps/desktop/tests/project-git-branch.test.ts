import { beforeEach, expect, it, vi } from "vitest";
const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call }));
import {
  cachedProjectBranch,
  cachedProjectBranches,
  invalidateProjectBranch,
  readProjectBranch,
  rememberProjectBranch,
} from "../src/lib/project-git-branch";
const scope = (id = crypto.randomUUID()) => ({
  projectId: id,
  projectPath: "/repo/" + id,
  sessionId: "a",
});
beforeEach(() => {
  call.mockReset();
});

it("shows cached branches across conversation mounts and coalesces concurrent reads", async () => {
  const project = scope();
  let release!: (value: unknown) => void;
  call.mockReturnValue(new Promise((resolve) => (release = resolve)));
  const first = readProjectBranch(project);
  const another = readProjectBranch({ ...project, sessionId: "b" });
  expect(call).toHaveBeenCalledOnce();
  release({ branch: "feature/ui", branches: [] });
  await Promise.all([first, another]);
  expect(cachedProjectBranch(project)?.branch).toBe("feature/ui");
  await readProjectBranch({ ...project, sessionId: "c" });
  expect(call).toHaveBeenCalledOnce();
});

it("keeps project paths isolated and refreshes the label after its short lifetime", async () => {
  const project = scope();
  let now = 100_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    call.mockResolvedValue({ branch: "main", branches: [] });
    await readProjectBranch(project);
    expect(cachedProjectBranch({ ...project, projectPath: "/other" })).toBeUndefined();
    now += 16_000;
    call.mockResolvedValue({ branch: "changed-externally", branches: [] });
    await readProjectBranch(project);
    expect(call).toHaveBeenCalledTimes(2);
    expect(cachedProjectBranch(project)?.branch).toBe("changed-externally");
  } finally {
    clock.mockRestore();
  }
});

it("retains cached branch lists on header refresh and failed refreshes", async () => {
  const project = scope();
  call.mockResolvedValue({ branch: "main", branches: ["main", "feature/ui"] });
  await readProjectBranch(project, true);
  await readProjectBranch(project, true);
  expect(call).toHaveBeenCalledOnce();
  call.mockResolvedValue({ branch: "main", branches: [] });
  await readProjectBranch(project, false, true);
  expect(cachedProjectBranches(project)).toEqual(["main", "feature/ui"]);
  call.mockRejectedValue(Error("temporary failure"));
  await expect(readProjectBranch(project, false, true)).rejects.toThrow("temporary failure");
  expect(cachedProjectBranch(project)?.branch).toBe("main");
});

it("prevents a stale read from undoing a successful branch switch", async () => {
  const project = scope();
  let release!: (value: unknown) => void;
  call.mockReturnValue(new Promise((resolve) => (release = resolve)));
  const old = readProjectBranch(project);
  invalidateProjectBranch(project);
  rememberProjectBranch(project, { branch: "new", branches: [] });
  release({ branch: "old", branches: [] });
  expect((await old)?.branch).toBe("new");
  expect(cachedProjectBranch(project)?.branch).toBe("new");
});
