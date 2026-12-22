import type { Session } from "./types";
import type { LumoSettings } from "@lumo/protocol/lumo";
export type { LumoSettings } from "@lumo/protocol/lumo";

/** Drop retired execution limits when loading or saving older configurations. */
export function normalizeLumoSettings(settings: LumoSettings = {}): LumoSettings {
  return Object.fromEntries(
    [
      "agentId",
      "providerInstanceId",
      "profileId",
      "nativeModel",
      "reasoningEffort",
      "permissionMode",
      "confirmDispatch",
      "allowPluginWake",
      "instructions",
      "roleIds",
    ]
      .filter((key) => Object.hasOwn(settings, key) && settings[key as keyof LumoSettings] != null)
      .map((key) => [key, settings[key as keyof LumoSettings]]),
  );
}
export function lumoSelection(settings: LumoSettings): Partial<Session> {
  return Object.fromEntries(
    [
      "agentId",
      "providerInstanceId",
      "profileId",
      "nativeModel",
      "reasoningEffort",
      "permissionMode",
    ]
      .filter((key) => Object.hasOwn(settings, key))
      .map((key) => [key, settings[key as keyof LumoSettings]]),
  );
}
