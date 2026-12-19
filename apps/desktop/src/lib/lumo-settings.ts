import type { PermissionMode, Session } from "./types";

export interface LumoSettings {
  agentId?: string;
  providerInstanceId?: string;
  profileId?: string;
  nativeModel?: string;
  reasoningEffort?: string;
  permissionMode?: PermissionMode;
  confirmDispatch?: boolean;
  instructions?: string;
  /** Omitted by default: all roles available for automatic dispatch. */
  roleIds?: string[];
}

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
