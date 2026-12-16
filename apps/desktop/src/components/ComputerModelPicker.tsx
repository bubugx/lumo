import { useEffect, useState } from "react";
import type { RemoteModelOptions } from "@lumo/protocol/remote-types";
import { computerRequest } from "../lib/computer-workspace";
import { devices } from "../lib/devices";
import { errorText } from "../lib/bridge";
import { ModelPicker } from "./ModelPicker";

export function ComputerModelPicker({
  deviceId,
  agentId,
  workspaceId,
  sessionId,
  nativeModel,
  profileId = "",
  disabled,
  onChange,
  variant = "form",
}: {
  deviceId: string;
  agentId: string;
  workspaceId?: string;
  sessionId?: string;
  nativeModel?: string;
  profileId?: string;
  disabled?: boolean;
  onChange: (patch: { nativeModel?: string; profileId: string }) => void;
  variant?: "compact" | "form";
}) {
  const [models, setModels] = useState<RemoteModelOptions>();
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setModels(undefined);
    setFailure("");
    if (!agentId || disabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void computerRequest<RemoteModelOptions>(deviceId, "agent_models", {
      agentId,
      workspaceId,
      sessionId,
    })
      .then((value) => {
        if (active) {
          setModels(value);
          setFailure(value.error || "");
        }
      })
      .catch((error) => {
        if (active) setFailure(errorText(error));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [deviceId, agentId, workspaceId, sessionId, retry, disabled]);
  const profiles = models?.profiles || [];
  return (
    <ModelPicker
      variant={variant}
      disabled={!!disabled || !agentId}
      session={{ nativeModel, profileId }}
      catalog={{
        models: models?.native || [],
        profiles:
          profileId && !profiles.some((profile) => profile.id === profileId)
            ? [...profiles, { id: profileId, name: "当前模型配置" }]
            : profiles,
        agentName: devices
          .snapshotFor(deviceId)
          ?.snapshot.agents.find((agent) => agent.id === agentId)?.name,
        loading,
        error: failure,
        refresh: () => setRetry((value) => value + 1),
      }}
      patch={(patch) =>
        onChange({ profileId: patch.profileId || "", nativeModel: patch.nativeModel })
      }
    />
  );
}
