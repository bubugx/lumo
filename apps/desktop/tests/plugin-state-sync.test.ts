import { expect, test, vi } from "vitest";
import { syncPluginState } from "../src/lib/plugin-state-sync";

test("parallel and subsequent plugin reads share a successful state flush", async () => {
  let release!: () => void;
  const save = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const state = { save };
  const requests = [syncPluginState(state), syncPluginState(state), syncPluginState(state)];
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
  release();
  await Promise.all(requests);
  await syncPluginState(state);
  expect(save).toHaveBeenCalledTimes(1);
  const next = { ...state, save: vi.fn(async () => {}) };
  await syncPluginState(next);
  expect(next.save).toHaveBeenCalledTimes(1);
});

test("a failed save blocks native reads but can be retried", async () => {
  const state = {
    save: vi.fn().mockRejectedValueOnce(Error("disk unavailable")).mockResolvedValue(undefined),
  };
  await expect(syncPluginState(state)).rejects.toThrow("disk unavailable");
  await syncPluginState(state);
  expect(state.save).toHaveBeenCalledTimes(2);
});

test("streamed messages and navigation share authorization, permission changes require a new barrier", async () => {
  const save = vi.fn(async () => {});
  const initial = {
    save,
    plugins: [{ id: "p", enabled: true, manifest: { permissions: ["storage"] } }],
    sessions: [{ id: "s", messages: [] }],
    workspaces: [],
    resources: [],
    activeWorkspace: "",
    activeSession: "s",
  } as any;
  await syncPluginState(initial);
  await syncPluginState({
    ...initial,
    page: "workbench",
    sessions: [{ ...initial.sessions[0], messages: [{ text: "stream delta" }] }],
  });
  expect(save).toHaveBeenCalledTimes(1);
  await syncPluginState({
    ...initial,
    sessions: [{ ...initial.sessions[0], permissionMode: "full" }],
  });
  expect(save).toHaveBeenCalledTimes(2);
  await syncPluginState({
    ...initial,
    plugins: [{ ...initial.plugins[0], enabled: false }],
  });
  expect(save).toHaveBeenCalledTimes(3);
  await syncPluginState({
    ...initial,
    plugins: [
      { ...initial.plugins[0], settings: { backgroundOnly: true, backgroundOnlyRevision: "a" } },
    ],
  });
  expect(save).toHaveBeenCalledTimes(4);
  await syncPluginState({
    ...initial,
    plugins: [
      { ...initial.plugins[0], settings: { backgroundOnly: true, backgroundOnlyRevision: "b" } },
    ],
  });
  expect(save).toHaveBeenCalledTimes(5);
});
