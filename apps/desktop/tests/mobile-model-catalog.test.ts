import { expect, test, vi } from "vitest";
import {
  createModelCatalogCache,
  modelScopeKey,
  type ModelScope,
} from "@lumo/protocol/remote-model-catalog";
import { selectedReasoningModel } from "../../mobile/model-catalog";
import type { RemoteModelOptions } from "@lumo/protocol/remote-types";
import {
  agentReasoningEfforts,
  modelReasoningEfforts,
  visibleModelReasoningEfforts,
} from "@lumo/protocol/reasoning-effort";

const scope: ModelScope = { deviceId: "device", agentId: "codex", workspaceId: "project" };
const catalog: RemoteModelOptions = {
  native: [
    {
      id: "model",
      name: "模型",
      isDefault: true,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
    },
  ],
  profiles: [{ id: "profile", name: "自定义模型" }],
};
function storage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: vi.fn(async (key: string) => data.get(key) || null),
    setItem: vi.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
  };
}

test("reopening a fresh model catalog shares the request and avoids another network round trip", async () => {
  let finish!: (value: RemoteModelOptions) => void;
  const request = vi.fn(
    () =>
      new Promise<RemoteModelOptions>((resolve) => {
        finish = resolve;
      }),
  );
  const cache = createModelCatalogCache(request);
  const first = cache.load(scope),
    second = cache.load(scope);
  expect(first).toBe(second);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  finish(catalog);
  await first;
  await cache.load(scope);
  expect(request).toHaveBeenCalledOnce();
});

test.each([
  { deviceId: "other" },
  { agentId: "other" },
  { providerInstanceId: "account" },
  { workspaceId: "other" },
  { sessionId: "session" },
])("model catalogs isolate their context: %j", async (change) => {
  const request = vi.fn(async () => catalog);
  const cache = createModelCatalogCache(request);
  await cache.load(scope);
  const next = { ...scope, ...change };
  expect(modelScopeKey(next)).not.toBe(modelScopeKey(scope));
  expect(cache.peek(next)).toBeUndefined();
  await cache.load(next);
  expect(request).toHaveBeenCalledTimes(2);
});

test("model metadata survives a restart without persisting extra discovery fields", async () => {
  const saved = storage();
  const cache = createModelCatalogCache(
    async () =>
      ({
        ...catalog,
        native: [{ ...catalog.native[0], internalCredential: "must-not-persist" }],
      }) as RemoteModelOptions,
    saved,
  );
  await cache.load(scope);
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalled());
  expect([...saved.data.values()].join()).not.toContain("must-not-persist");
  let finish!: (value: RemoteModelOptions) => void;
  const request = vi.fn(() => new Promise<RemoteModelOptions>((resolve) => (finish = resolve)));
  const restarted = createModelCatalogCache(request, saved);
  await restarted.restore();
  expect(restarted.peek(scope)?.native[0].supportedReasoningEfforts).toEqual(
    catalog.native[0].supportedReasoningEfforts,
  );
  expect(request).not.toHaveBeenCalled();
  const refresh = restarted.load(scope);
  await vi.waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith(scope, false));
  expect(restarted.peek(scope)?.native[0].id).toBe("model");
  finish({ ...catalog, native: [{ id: "new", name: "新模型" }] });
  await refresh;
  expect(restarted.peek(scope)?.native[0].id).toBe("new");
});

test("stale entries stay visible while refreshing, including a catalog saved days ago", async () => {
  let now = 1000,
    finish!: (value: RemoteModelOptions) => void;
  const request = vi.fn(async () => catalog);
  const saved = storage();
  await createModelCatalogCache(request, saved, () => now).load(scope);
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalled());
  now += 2 * 86_400_000;
  const cache = createModelCatalogCache(request, saved, () => now);
  await cache.restore();
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const refresh = cache.load(scope);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(cache.peek(scope)?.native[0].id).toBe("model");
  finish({ native: [{ id: "new", name: "新模型" }], profiles: [] });
  await refresh;
  expect(cache.peek(scope)?.native[0].id).toBe("new");
});

test("failed background refresh preserves the cached catalog and its original timestamp", async () => {
  let now = 1000;
  const request = vi.fn(async () => catalog);
  const cache = createModelCatalogCache(request, undefined, () => now);
  await cache.load(scope);
  now += 300_001;
  request.mockRejectedValueOnce(new Error("offline"));
  await expect(cache.load(scope)).rejects.toThrow("offline");
  expect(cache.peek(scope)?.native[0].id).toBe("model");
  request.mockResolvedValueOnce({ native: [], profiles: [], error: "discovery failed" });
  expect((await cache.load(scope)).native[0].id).toBe("model");
  await cache.load(scope);
  expect(request).toHaveBeenCalledTimes(4);
});

test("initial failure is retried and explicit refresh bypasses freshness", async () => {
  const request = vi.fn(async () => catalog);
  request.mockRejectedValueOnce(new Error("offline"));
  const cache = createModelCatalogCache(request);
  await expect(cache.load(scope)).rejects.toThrow("offline");
  await cache.load(scope);
  await cache.load(scope, true);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith(scope, true);
});

test("an explicit refresh still reaches the host during a silent refresh", async () => {
  let finish!: (value: RemoteModelOptions) => void;
  const updated = { ...catalog, native: [{ id: "updated", name: "已刷新" }] };
  const request = vi
    .fn(async (_scope: ModelScope, _refresh: boolean) => updated)
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const cache = createModelCatalogCache(request);
  const automatic = cache.load(scope);
  await vi.waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith(scope, false));
  const manual = cache.load(scope, true);
  finish(catalog);
  await expect(automatic).resolves.toMatchObject({ native: [{ id: "model" }] });
  await expect(manual).resolves.toMatchObject({ native: [{ id: "updated" }] });
  expect(request).toHaveBeenLastCalledWith(scope, true);
  expect(cache.peek(scope)?.native[0].id).toBe("updated");
});

test("revocation discards pending results and removes persisted catalogs for that device", async () => {
  const saved = storage();
  let finish!: (value: RemoteModelOptions) => void;
  const request = vi.fn(async () => catalog);
  const cache = createModelCatalogCache(request, saved);
  await cache.load(scope);
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = cache.load(scope, true);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  cache.invalidateDevice(scope.deviceId);
  finish(catalog);
  await expect(pending).rejects.toThrow("授权已变化");
  expect(cache.peek(scope)).toBeUndefined();
  await vi.waitFor(() => expect([...saved.data.values()]).toEqual(["[]"]));
  const restarted = createModelCatalogCache(request, saved);
  await restarted.restore();
  expect(restarted.peek(scope)).toBeUndefined();
});

test("unavailable or corrupted storage cannot prevent a live catalog load", async () => {
  const saved = storage();
  saved.getItem.mockResolvedValueOnce("not-json");
  saved.setItem.mockRejectedValue(new Error("full"));
  const cache = createModelCatalogCache(async () => catalog, saved);
  expect((await cache.load(scope)).native[0].id).toBe("model");
});

test("revoking a device before startup hydration preserves other devices' saved catalogs", async () => {
  const saved = storage();
  const other = { ...scope, deviceId: "other" };
  const request = vi.fn(async () => catalog);
  const initial = createModelCatalogCache(request, saved);
  await initial.load(scope);
  await initial.load(other);
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalledTimes(2));
  const restarted = createModelCatalogCache(request, saved);
  restarted.invalidateDevice(scope.deviceId);
  await restarted.restore();
  expect(restarted.peek(scope)).toBeUndefined();
  expect(restarted.peek(other)?.native[0].id).toBe("model");
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalledTimes(3));
  expect(JSON.parse([...saved.data.values()][0]).map(([key]: [string]) => key)).toEqual([
    modelScopeKey(other),
  ]);
});

test("Cursor reuses saved variants across projects and sessions on the same account", async () => {
  const first = { ...scope, agentId: "cursor" };
  const second = { ...first, workspaceId: "other", sessionId: "existing", reasoningModel: "low" };
  const saved = storage();
  const request = vi.fn(async () => catalog);
  const initial = createModelCatalogCache(request, saved);
  await initial.load(first);
  await initial.load(second);
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledOnce();
  const restarted = createModelCatalogCache(request, saved);
  await restarted.restore();
  expect(restarted.peek(second)?.native[0].id).toBe("model");
  expect(restarted.peek({ ...second, providerInstanceId: "another" })).toBeUndefined();
});

test("persistent and memory caches retain at most 32 contexts", async () => {
  const saved = storage();
  const cache = createModelCatalogCache(async () => catalog, saved);
  for (let i = 0; i < 35; i++) await cache.load({ ...scope, sessionId: String(i) });
  expect(cache.peek({ ...scope, sessionId: "0" })).toBeUndefined();
  expect(cache.peek({ ...scope, sessionId: "34" })).toBeDefined();
  await vi.waitFor(() => {
    const entries = JSON.parse([...saved.data.values()][0]);
    expect(entries).toHaveLength(32);
    expect(JSON.parse(entries.at(-1)[0]).at(-1)).toBe("34");
  });
});

test("older hosts only expose reasoning choices for the selected native or CLI default model", () => {
  expect(selectedReasoningModel(catalog, "")?.id).toBe("model");
  expect(selectedReasoningModel(catalog, "native:model")?.supportedReasoningEfforts).toHaveLength(
    2,
  );
  expect(selectedReasoningModel(catalog, "custom:profile")).toBeUndefined();
  expect(selectedReasoningModel(catalog, "native:removed")).toBeUndefined();
});

test("Agent reasoning capabilities apply to custom, unknown and metadata-free models after cache restore", async () => {
  const saved = storage();
  const capabilities = agentReasoningEfforts("codex");
  const withCapabilities = {
    ...catalog,
    reasoningEfforts: capabilities,
    native: [...catalog.native, { id: "plain", name: "无模型档位信息" }],
  };
  const cache = createModelCatalogCache(async () => withCapabilities, saved);
  await cache.load(scope);
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalled());
  const restarted = createModelCatalogCache(async () => withCapabilities, saved);
  await restarted.restore();
  const restored = restarted.peek(scope);
  expect(restored?.reasoningEfforts).toEqual(capabilities);
  for (const selection of ["custom:profile", "native:removed", "native:plain"]) {
    const model = selectedReasoningModel(restored, selection);
    expect(model?.supportedReasoningEfforts).toEqual(capabilities);
    expect(model?.defaultReasoningEffort).toBeUndefined();
  }
  expect(selectedReasoningModel(restored, "")?.supportedReasoningEfforts).toEqual(
    catalog.native[0].supportedReasoningEfforts,
  );
  expect(
    selectedReasoningModel({ native: [], profiles: [], reasoningEfforts: [] }, "custom:p"),
  ).toBeUndefined();
});

test("reasoning capabilities respect advertised model choices and the selected Agent protocol", () => {
  expect(modelReasoningEfforts("codex", catalog.native[0])).toEqual(
    catalog.native[0].supportedReasoningEfforts,
  );
  expect(modelReasoningEfforts("codex")).toEqual(agentReasoningEfforts("codex"));
  for (const protocol of ["claude", "acp"]) {
    expect(modelReasoningEfforts(protocol, catalog.native[0])).toEqual(
      catalog.native[0].supportedReasoningEfforts,
    );
    expect(modelReasoningEfforts(protocol)).toEqual([]);
  }
  for (const protocol of ["zcode", "a2a", undefined])
    expect(modelReasoningEfforts(protocol, catalog.native[0])).toEqual([]);
});

test("a model-specific ACP catalog keeps its advertised values and scope after reload", async () => {
  const saved = storage();
  const selected = { ...scope, agentId: "codebuddy", reasoningModel: "fixture" };
  const other = { ...selected, reasoningModel: "other" };
  const capability = { reasoningEffort: "extra.high", label: "Extra High" };
  const cache = createModelCatalogCache(
    async () => ({
      profiles: [],
      native: [{ id: "fixture", name: "Fixture", supportedReasoningEfforts: [capability] }],
    }),
    saved,
  );
  await cache.load(selected);
  await vi.waitFor(() => expect(saved.setItem).toHaveBeenCalled());
  const restarted = createModelCatalogCache(vi.fn(), saved);
  await restarted.restore();
  expect(
    selectedReasoningModel(restarted.peek(selected), "native:fixture")?.supportedReasoningEfforts,
  ).toEqual([capability]);
  expect(restarted.peek(other)).toBeUndefined();
});

test("Sol displays five choices and retains max in the model capability catalog", () => {
  const supportedReasoningEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"].map(
    (reasoningEffort) => ({ reasoningEffort }),
  );
  const efforts = modelReasoningEfforts("codex", { supportedReasoningEfforts });
  expect(
    visibleModelReasoningEfforts("gpt-6.2-sol", efforts).map((item) => item.reasoningEffort),
  ).toEqual(["low", "medium", "high", "xhigh", "ultra"]);
  expect(efforts).toContainEqual({ reasoningEffort: "max" });
  expect(visibleModelReasoningEfforts("another-model", efforts)).toBe(efforts);
  const withoutUltra = efforts.filter((item) => item.reasoningEffort !== "ultra");
  expect(visibleModelReasoningEfforts("gpt-6.2-sol", withoutUltra)).toBe(withoutUltra);
});

test("Astra ends the depth scale at Ultra and retains persistent mode in the catalog", () => {
  const efforts = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"].map(
    (reasoningEffort) => ({ reasoningEffort }),
  );
  const visible = visibleModelReasoningEfforts("gpt-6.3-astra", efforts);
  expect(visible.map((effort) => effort.reasoningEffort)).toEqual([
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
  ]);
  expect(efforts.at(-1)?.reasoningEffort).toBe("persistent");
  expect(visibleModelReasoningEfforts("other-provider-model", efforts)).toBe(efforts);
});
