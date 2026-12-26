// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent, Detection } from "../src/lib/types";
import type { LaunchSelection } from "../src/lib/launch-selection";
import { Onboarding } from "../src/components/Onboarding";
const f = vi.hoisted(() => ({ probe: vi.fn(), refresh: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  desktop: false,
  uid: () => "id",
  call: f.probe,
  errorText: String,
}));
vi.mock("../src/lib/store", () => {
  const hub = {
    agents: [
      { id: "codex", name: "Codex", protocol: "codex", command: "codex", args: [], env: {} },
    ] as Agent[],
    detections: [{ id: "codex", installed: true, readiness: "ready" }],
    profiles: [],
    providerInstances: ["work", "personal"].map((id) => ({
      id,
      agentId: "codex",
      name: id,
      createdAt: 1,
    })),
  };
  return {
    useHub: Object.assign(() => hub, { getState: () => hub }),
    refreshAgentDetections: f.refresh,
  };
});
vi.mock("../src/lib/onboarding", () => {
  const value = {
    progress: {
      version: 1,
      step: "connect",
      startedAt: 1,
      selection: { agentId: "codex", profileId: "", providerInstanceId: "work" },
    },
    loaded: true,
    error: "",
  };
  return {
    useOnboarding: Object.assign(() => value, { getState: () => value }),
    loadOnboardingProgress: async () => {},
    saveOnboardingProgress: async () => {},
  };
});
vi.mock("../src/components/SetupConnection", async () => {
  const { useHub } = await import("../src/lib/store");
  const { inspectLaunchSelection } = await import("../src/lib/launch-selection");
  return {
    SetupConnection: ({
      choice,
      onChange,
      accountDetection,
      onRefresh,
    }: {
      choice: LaunchSelection;
      onChange: (next: LaunchSelection) => void;
      accountDetection?: Detection;
      onRefresh: () => void;
    }) =>
      createElement(
        "div",
        {},
        createElement(
          "output",
          { "data-testid": "status" },
          inspectLaunchSelection(useHub.getState(), choice, accountDetection).state,
        ),
        ...["work", "personal", ""].map((id) =>
          createElement(
            "button",
            {
              key: id,
              onClick: () => onChange({ ...choice, providerInstanceId: id || undefined }),
            },
            id || "default",
          ),
        ),
        createElement("button", { onClick: onRefresh }, "probe"),
      ),
  };
});
vi.mock("../src/components/CliManager", () => ({ CliManager: () => null }));
vi.mock("../src/components/ProviderAccounts", () => ({ ProviderAccounts: () => null }));
vi.mock("../src/components/ModelProfileForm", () => ({ ModelProfileForm: () => null }));
vi.mock("../src/components/A2aAgents", () => ({ A2aAgents: () => null }));
vi.mock("../src/components/FeatureTour", () => ({ FeatureTour: () => null }));
vi.mock("../src/components/SetupImport", () => ({ SetupImport: () => null }));
let root: ReturnType<typeof createRoot>;
let container: HTMLElement;
const status = () => document.querySelector('[data-testid="status"]')?.textContent;
async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  )!;
  await act(async () => button.click());
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  f.refresh.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(Onboarding, { onClose: vi.fn() })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
it.each([true, false])(
  "isolates and restores account results when work readiness is %s",
  async (ready) => {
    f.probe.mockImplementation(async (_method, { agents }: { agents: Agent[] }) => [
      {
        id: "codex",
        installed: true,
        readiness: (agents[0].instanceId === "work") === ready ? "ready" : "login_required",
      },
    ]);
    await click("probe");
    expect(status()).toBe(ready ? "connected" : "login");
    await click("personal");
    expect(status()).toBe("unverified");
    await click("probe");
    expect(status()).toBe(ready ? "login" : "connected");
    await click("work");
    expect(status()).toBe(ready ? "connected" : "login");
    await click("default");
    expect(status()).toBe("connected");
    await click("personal");
    expect(status()).toBe(ready ? "login" : "connected");
  },
);
it("discards a late response after the selected account changes", async () => {
  let resolve!: (result: Detection[]) => void;
  f.probe.mockReturnValue(
    new Promise<Detection[]>((done) => {
      resolve = done;
    }),
  );
  await click("probe");
  await click("personal");
  await act(async () => resolve([{ id: "codex", installed: true, readiness: "ready" }]));
  expect(status()).toBe("unverified");
});
