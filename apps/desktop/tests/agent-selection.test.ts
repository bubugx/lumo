import { afterEach, expect, it, vi } from "vitest";
import { agentSelection, rememberAgentSelection } from "../src/lib/agent-selection";
afterEach(() => vi.unstubAllGlobals());
it("remembers independent models, reasoning and accounts across Agent switches", () => {
  const storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  rememberAgentSelection({
    agentId: "codex",
    profileId: "",
    nativeModel: "gpt-codex",
    reasoningEffort: "high",
  });
  rememberAgentSelection({
    agentId: "cursor",
    profileId: "",
    nativeModel: "gemini-high",
    providerInstanceId: "cursor-account",
  });
  expect(agentSelection("codex")).toMatchObject({
    nativeModel: "gpt-codex",
    reasoningEffort: "high",
  });
  expect(agentSelection("cursor")).toMatchObject({
    nativeModel: "gemini-high",
    providerInstanceId: "cursor-account",
  });
  rememberAgentSelection({ agentId: "cursor", profileId: "" });
  expect(agentSelection("cursor").nativeModel).toBeUndefined();
  expect(agentSelection("codex").nativeModel).toBe("gpt-codex");
});
it("tolerates invalid saved settings and unavailable storage", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => "broken",
    setItem: () => {
      throw Error("no storage");
    },
  });
  expect(agentSelection("cursor")).toMatchObject({ profileId: "" });
  expect(() => rememberAgentSelection({ agentId: "cursor", profileId: "" })).not.toThrow();
});
