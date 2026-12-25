import { beforeEach, expect, it, vi } from "vitest";
import type { Agent } from "../src/lib/types";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mock.call }));
import {
  cachedModels,
  discoverModels,
  modelCacheKey,
  invalidateModelCatalogs,
} from "../src/lib/agent-models";
beforeEach(() => {
  invalidateModelCatalogs();
  mock.call.mockReset();
});
it("isolates account catalogs and discards in-flight caches after an explicit login change", async () => {
  const agent = {
    id: "account-agent",
    command: "cli",
    args: [],
    env: {},
    protocol: "codex",
  } as unknown as Agent;
  const first = { ...agent, instanceId: "first" },
    second = { ...agent, instanceId: "second" };
  expect(modelCacheKey(first)).not.toBe(modelCacheKey(second));
  let resolve!: (items: unknown) => void;
  mock.call.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
  const old = discoverModels(first);
  await vi.waitFor(() => expect(mock.call).toHaveBeenCalledTimes(1));
  invalidateModelCatalogs();
  mock.call.mockResolvedValueOnce([{ id: "fresh", name: "新账号模型" }]);
  const fresh = discoverModels(first);
  await fresh;
  resolve([{ id: "stale", name: "旧账号模型" }]);
  await expect(old).rejects.toThrow("账号已变化");
  expect(cachedModels(modelCacheKey(first))).toEqual([{ id: "fresh", name: "新账号模型" }]);
});
it("does not start a discovery for an account invalidated during storage restoration", async () => {
  const agent = { id: "changed-account", protocol: "codex" } as Agent;
  const discovery = discoverModels(agent);
  invalidateModelCatalogs();
  await expect(discovery).rejects.toThrow("账号已变化");
  expect(mock.call).not.toHaveBeenCalled();
});
it("honors an explicit refresh concurrent with a fresh cache hit", async () => {
  const agent = { id: "fresh-account", protocol: "codex" } as Agent;
  const cached = [{ id: "old", name: "旧模型" }];
  const updated = [{ id: "new", name: "新模型" }];
  mock.call.mockResolvedValueOnce(cached).mockResolvedValueOnce(updated);
  await discoverModels(agent);
  const read = discoverModels(agent);
  const refresh = discoverModels(agent, undefined, true);
  await expect(read).resolves.toEqual(cached);
  await expect(refresh).resolves.toEqual(updated);
  expect(cachedModels(modelCacheKey(agent))).toEqual(updated);
});
it("shares in-flight discovery and cached catalogs while isolating command, environment and cwd", async () => {
  const agent = {
    id: "model-cache-test",
    command: "cli",
    args: [],
    env: {},
    protocol: "acp",
  } as unknown as Agent;
  let resolve!: (v: unknown) => void;
  mock.call.mockImplementation(() => new Promise((r) => (resolve = r)));
  const one = discoverModels(agent, "/a"),
    two = discoverModels(agent, "/a");
  expect(one).toBe(two);
  await vi.waitFor(() => expect(mock.call).toHaveBeenCalledTimes(1));
  expect(mock.call).toHaveBeenCalledTimes(1);
  const models = [{ id: "auto", name: "自动" }];
  resolve(models);
  await one;
  expect(await discoverModels(agent, "/a")).toEqual(models);
  expect(mock.call).toHaveBeenCalledTimes(1);
  expect(cachedModels(modelCacheKey(agent, "/a"))).toEqual(models);
  mock.call.mockResolvedValue([{ id: "fresh", name: "新模型" }]);
  await discoverModels(agent, "/a", true);
  expect(mock.call).toHaveBeenCalledTimes(2);
  await discoverModels(agent, "/b");
  expect(mock.call).toHaveBeenCalledTimes(3);
  await discoverModels({ ...agent, command: "other" }, "/a");
  expect(mock.call).toHaveBeenCalledTimes(4);
  await discoverModels({ ...agent, env: { MODE: "test" } }, "/a");
  expect(mock.call).toHaveBeenCalledTimes(5);
});
it("restores a catalog after a module restart without persisting Agent credentials", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  try {
    const agent = {
      id: "persisted-agent",
      command: "cli",
      args: [],
      env: { API_KEY: "private-test-credential" },
      protocol: "acp",
    } as unknown as Agent;
    const models = [{ id: "catalog-model", name: "模型", isDefault: true }];
    mock.call.mockResolvedValue(models);
    await discoverModels(agent, "/test-project");
    await vi.waitFor(() => expect([...storage.values()][0]).toContain("catalog-model"));
    const saved = [...storage.values()][0];
    expect(saved).not.toContain("private-test-credential");
    expect(saved).not.toContain("/test-project");
    vi.resetModules();
    const reloaded = await import("../src/lib/agent-models");
    expect(await reloaded.restoreModels(reloaded.modelCacheKey(agent, "/test-project"))).toEqual(
      models,
    );
    expect(mock.call).toHaveBeenCalledTimes(1);
    expect(await reloaded.discoverModels(agent, "/test-project")).toEqual(models);
    expect(await reloaded.discoverModels(agent, "/test-project")).toEqual(models);
    expect(mock.call).toHaveBeenCalledTimes(2);
    await reloaded.discoverModels(agent, "/test-project", true);
    await reloaded.discoverModels({ ...agent, env: { API_KEY: "changed" } }, "/test-project");
    expect(mock.call).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("shows an older saved catalog while a fresh discovery is pending, and keeps it after a failure", async () => {
  vi.resetModules();
  const agent = {
    id: "stale-agent",
    command: "cli",
    args: [],
    env: {},
    protocol: "acp",
  } as unknown as Agent;
  const key = modelCacheKey(agent, "/stale");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hash = Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
  const models = [{ id: "older-model", name: "已有模型" }];
  const storage = JSON.stringify([{ key: hash, at: Date.now() - 2 * 86400000, items: models }]);
  vi.stubGlobal("localStorage", { getItem: () => storage, setItem: vi.fn() });
  try {
    const reloaded = await import("../src/lib/agent-models");
    expect(await reloaded.restoreModels(key)).toEqual(models);
    mock.call.mockRejectedValueOnce(Error("offline"));
    await expect(reloaded.discoverModels(agent, "/stale")).rejects.toThrow("offline");
    expect(reloaded.cachedModels(key)).toEqual(models);
    mock.call.mockResolvedValueOnce([{ id: "new", name: "已刷新" }]);
    expect(await reloaded.discoverModels(agent, "/stale")).toEqual([{ id: "new", name: "已刷新" }]);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("failed discovery can retry and does not poison the pending map", async () => {
  const agent = {
    id: "failed-cache-test",
    command: "cli",
    args: [],
    env: {},
    protocol: "acp",
  } as unknown as Agent;
  mock.call.mockRejectedValueOnce(Error("offline"));
  await expect(discoverModels(agent)).rejects.toThrow("offline");
  mock.call.mockResolvedValueOnce([]);
  expect(await discoverModels(agent)).toEqual([]);
});
it("reuses Cursor's account catalog across projects without mixing credentials or explicit refreshes", async () => {
  const agent = {
    id: "cursor",
    command: "cursor-agent",
    args: ["acp"],
    env: {},
    protocol: "acp",
  } as unknown as Agent;
  const models = [{ id: "auto", name: "Auto", isDefault: true }];
  mock.call.mockResolvedValue(models);
  expect(await discoverModels(agent, "/project-a")).toEqual(models);
  expect(await discoverModels(agent, "/project-b")).toEqual(models);
  expect(mock.call).toHaveBeenCalledTimes(1);
  expect(modelCacheKey(agent, "/project-a")).toBe(modelCacheKey(agent, "/project-b"));
  await discoverModels(agent, "/project-b", true);
  expect(mock.call).toHaveBeenCalledTimes(2);
  await discoverModels({ ...agent, env: { ACCOUNT: "other" } }, "/project-b");
  expect(mock.call).toHaveBeenCalledTimes(3);
  expect(await discoverModels(agent, "/project-a", false, "target-low")).toEqual(models);
  expect(await discoverModels(agent, "/project-b", false, "target-high")).toEqual(models);
  expect(mock.call).toHaveBeenCalledTimes(3);
  expect(modelCacheKey(agent, "/project-a", "target-low")).toBe(
    modelCacheKey(agent, "/project-b", "target-high"),
  );
  await discoverModels(agent, "/project-a", true, "target-high");
  expect(mock.call).toHaveBeenLastCalledWith("discover_agent_models", {
    agent,
    cwd: "/project-a",
    reasoningModel: undefined,
  });
});
