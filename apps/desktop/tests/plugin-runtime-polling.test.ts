// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { PluginRuntimes } from "../src/components/PluginRuntimes";
import type { Plugin } from "../src/lib/types";

const mocks = vi.hoisted(() => ({ call: vi.fn(), listen: vi.fn(), getState: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mocks.call, desktop: true, errorText: String }));
vi.mock("../src/lib/store", () => ({
  useHub: { subscribe: () => () => {}, getState: mocks.getState },
}));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

test("queued events wake the plugin, drain jobs, and reopen failed runtimes", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const plugin: Plugin = {
    id: "test.plugin",
    path: "",
    enabled: true,
    script: "",
    panelHtml: "",
    manifest: {
      id: "test.plugin",
      name: "Test tool",
      description: "",
      version: "1.0.0",
      apiVersion: 1,
      permissions: ["agent.tools"],
      contributes: { tools: [{ method: "plugin.command", name: "read" }] },
    },
  };
  const job = {
    sessionId: "session",
    commandId: "read",
    claim: "claim",
    request: { reference: "ref", scope: {}, tool: "read", input: {}, readOnly: true },
  };
  const nextJob = { ...job, commandId: "next", claim: "next-claim" };
  const queued = [job];
  mocks.listen.mockResolvedValue(() => {});
  mocks.getState.mockReturnValue({
    plugins: [plugin],
    sessions: [{ id: "session", workspaceId: "origin-project" }, { id: "foreground" }],
    activeSession: "foreground",
    save: async () => {},
  });
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "plugin_tool_pending") return queued.length ? [plugin.id] : [];
    if (command === "plugin_tool_runtime" && args.action === "claim") {
      return queued.shift() ?? null;
    }
  });
  const claims = () =>
    mocks.call.mock.calls.filter(
      ([command, args]) => command === "plugin_tool_runtime" && args.action === "claim",
    );
  const opens = () =>
    mocks.call.mock.calls.filter(([command]) => command === "plugin_surface_open");
  const pendingReads = () =>
    mocks.call.mock.calls.filter(([command]) => command === "plugin_tool_pending");
  const listener = (event: string) => mocks.listen.mock.calls.find(([name]) => name === event)?.[1];
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const respond = async (instance: string, claim: string) => {
    await act(async () =>
      listener(`plugin-surface-${instance}`)({
        payload: { id: 1, method: "tools.respond", args: { claim, result: {} } },
      }),
    );
  };
  try {
    await import("../src/components/PluginHost");
    await act(async () => root.render(createElement(PluginRuntimes, { plugins: [plugin] })));
    await advance(0);
    expect(claims()).toHaveLength(1);
    const first = opens()[0][1].instance;
    await respond(first, job.claim);
    const beforeIdle = claims().length;
    const readsBeforeIdle = pendingReads().length;
    await advance(60_000);
    expect(claims()).toHaveLength(beforeIdle);
    expect(pendingReads()).toHaveLength(readsBeforeIdle + 4);

    const receive = listener(`plugin-surface-${first}`);
    await act(async () => receive({ payload: { event: "runtime.status", phase: "error" } }));
    await advance(2000);
    expect(opens()).toHaveLength(1);

    queued.push(job, nextJob);
    await act(async () => listener("plugin-tool-queued")({ payload: null }));
    expect(opens()).toHaveLength(2);
    const replacement = opens()[1][1].instance;
    expect(mocks.call).toHaveBeenCalledWith("plugin_surface_send", {
      instance: replacement,
      message: { event: "tools.request", detail: job },
    });
    await respond(replacement, job.claim);
    expect(mocks.call).toHaveBeenCalledWith("plugin_surface_send", {
      instance: replacement,
      message: { event: "tools.request", detail: nextJob },
    });
    await respond(replacement, nextJob.claim);

    queued.push(job);
    await advance(15_000);
    expect(queued).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
