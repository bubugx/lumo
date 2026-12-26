import { create } from "zustand";
import { modelReasoningEfforts } from "@lumo/protocol/reasoning-effort";
import { modelCacheKey, restoreModels } from "./agent-models";
import type { AgentSelection } from "./agent-selection";
import type { Hub } from "./hub-types";
import { skydiveVoiceSupported } from "./plugin-permissions";
import type { Agent, Profile } from "./types";

const storageKey = "lumo.skydive.voice.v1";
export const skydiveDirectId = "skydive-direct";
export type SkydiveSelection = Pick<AgentSelection, "profileId" | "nativeModel"> & {
  agentId: string;
  direct?: boolean;
  directProfileId?: string;
};

function readSelection(): SkydiveSelection {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
    const string = (value: unknown) => (typeof value === "string" ? value : undefined);
    return {
      agentId: string(saved?.agentId) || "",
      profileId: string(saved?.profileId) || "",
      nativeModel: string(saved?.nativeModel),
      direct: saved?.direct === true,
      directProfileId: string(saved?.directProfileId),
    };
  } catch {
    return { agentId: "", profileId: "" };
  }
}

export const useSkydiveSelection = create<{ selection: SkydiveSelection }>(() => ({
  selection: readSelection(),
}));

export function setSkydiveSelection(selection: SkydiveSelection) {
  localStorage.setItem(storageKey, JSON.stringify(selection));
  useSkydiveSelection.setState({ selection });
}

export function skydiveVoiceEnabled(hub: Pick<Hub, "plugins">) {
  const installed = hub.plugins.filter((plugin) => plugin.id === "lumo.skydive");
  return (
    installed.length === 1 && installed[0].enabled && skydiveVoiceSupported(installed[0].manifest)
  );
}

export function skydiveAgents(hub: Pick<Hub, "agents" | "detections">) {
  return hub.agents.filter((agent) =>
    hub.detections.some((entry) => entry.id === agent.id && entry.installed),
  );
}

export function skydiveSelection(available: Agent[], saved: SkydiveSelection) {
  const agent = available.find((entry) => entry.id === saved.agentId) || available[0];
  return {
    agent,
    selection: {
      agentId: agent?.id || "",
      profileId: agent?.id === saved.agentId ? saved.profileId : "",
      nativeModel: agent?.id === saved.agentId ? saved.nativeModel : undefined,
    },
  };
}

export const skydiveCustomModels = (agent?: Agent) =>
  !!agent && ["codex", "claude", "zcode"].includes(agent.protocol);

export function skydiveDirectProfiles(profiles: Profile[]) {
  return profiles.filter(
    (profile) => profile.hasKey && profile.baseUrl?.trim() && profile.model?.trim(),
  );
}

export async function resolveSkydiveAgent(hub: Hub, saved: SkydiveSelection) {
  const { agent, selection } = skydiveSelection(skydiveAgents(hub), saved);
  if (!agent) throw new Error("请在 Skydive 权限与设置中选择可用的 Agent。");
  const profile = hub.profiles.find((entry) => entry.id === selection.profileId);
  if (selection.profileId && !profile)
    throw new Error("Skydive 使用的自定义模型已移除，请重新选择。");
  if (profile && !skydiveCustomModels(agent))
    throw new Error(
      "此 Agent 使用原生或服务端模型。自定义模型可通过 Codex、Claude Code 或 ZCode 使用。",
    );
  const deepseek =
    profile &&
    /^https:\/\/api\.deepseek\.com(?::443)?(?:\/|$)/i.test(profile.baseUrl) &&
    /^deepseek-(?:v4-|chat$|reasoner$)/.test(profile.model);
  let reasoningEffort: string | undefined;
  if (agent.protocol === "claude") {
    reasoningEffort = "off";
  } else if (deepseek) {
    reasoningEffort = "none";
  } else if (!profile && ["codex", "acp"].includes(agent.protocol)) {
    const key = modelCacheKey(
      { ...agent, instanceId: undefined },
      undefined,
      selection.nativeModel,
    );
    const models = await restoreModels(key);
    const model = models?.find((item) =>
      selection.nativeModel ? item.id === selection.nativeModel : item.isDefault,
    );
    const efforts = modelReasoningEfforts(agent.protocol, model);
    const levels =
      agent.protocol === "codex"
        ? ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
        : ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
    reasoningEffort = levels.find((level) =>
      efforts.some((choice) => choice.reasoningEffort === level),
    );
  }
  return {
    name: agent.name,
    protocol: agent.protocol,
    selection: { ...selection, providerInstanceId: undefined, reasoningEffort },
  };
}

export async function resolveSkydiveExecution(hub: Hub, saved: SkydiveSelection) {
  if (!saved.direct) return resolveSkydiveAgent(hub, saved);
  const profile = skydiveDirectProfiles(hub.profiles).find(
    (entry) => entry.id === saved.directProfileId,
  );
  if (!profile) throw new Error("请在 Skydive 权限与设置中选择一个直连模型。");
  return {
    name: profile.name,
    protocol: skydiveDirectId,
    selection: { agentId: skydiveDirectId, profileId: profile.id },
  };
}
