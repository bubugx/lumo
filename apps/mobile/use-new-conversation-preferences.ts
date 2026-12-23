import AsyncStorage from "@react-native-async-storage/async-storage";
import type { PermissionMode } from "@lumo/protocol/native-wire";
import { isReasoningEffort } from "@lumo/protocol/reasoning-effort";
import { useEffect, useRef, useState } from "react";

type Preferences = {
  agentId: string;
  providerInstanceId: string;
  model: string;
  reasoningEffort: string;
  permissionMode: PermissionMode;
};

const defaults: Preferences = {
  agentId: "",
  providerInstanceId: "",
  model: "",
  reasoningEffort: "",
  permissionMode: "ask",
};

function readPreferences(raw: string | null): Preferences {
  const value: Partial<Record<keyof Preferences, unknown>> | null = JSON.parse(raw || "null");
  const permission = value?.permissionMode;
  return {
    agentId: typeof value?.agentId === "string" ? value.agentId : "",
    providerInstanceId:
      typeof value?.providerInstanceId === "string" ? value.providerInstanceId : "",
    model:
      typeof value?.model === "string" && /^(native|custom):.+$/u.test(value.model)
        ? value.model
        : "",
    reasoningEffort: isReasoningEffort(value?.reasoningEffort) ? value.reasoningEffort : "",
    permissionMode: permission === "auto" || permission === "full" ? permission : "ask",
  };
}

export function useNewConversationPreferences(deviceId?: string) {
  const key = deviceId ? `lumo.new-conversation.v1.${deviceId}` : "";
  const [loaded, setLoaded] = useState("");
  const cache = useRef(new Map<string, Preferences>());
  const writes = useRef(Promise.resolve());
  const [preferences, setPreferences] = useState(defaults);

  useEffect(() => {
    if (!key) return;
    let active = true;
    const restore = async () => {
      let value = cache.current.get(key);
      if (!value) {
        try {
          value = readPreferences(await AsyncStorage.getItem(key));
        } catch {
          value = defaults;
        }
      }
      if (!active) return;
      cache.current.set(key, value);
      setPreferences(value);
      setLoaded(key);
    };
    void restore();
    return () => {
      active = false;
    };
  }, [key]);

  const ready = !key || loaded === key;
  const remember = (changes: Partial<Preferences>) => {
    const current = cache.current.get(key);
    if (!key || !ready || !current) return;
    const next = { ...current, ...changes };
    cache.current.set(key, next);
    setPreferences(next);
    writes.current = writes.current
      .then(() => AsyncStorage.setItem(key, JSON.stringify(next)))
      .catch(() => {});
  };

  return { ready, preferences: key && ready ? preferences : defaults, remember };
}
