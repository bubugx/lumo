import { useEffect, useRef, useState } from "react";
import type { RemoteAgentSelection, RemoteModelOptions } from "@lumo/protocol/remote-types";
import { computerRequest, useComputerConnection } from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { ModelPicker, type ModelSelection } from "./ModelPicker";

export function ComputerModelPicker({
  deviceId,
  agentId,
  providerInstanceId,
  workspaceId,
  sessionId,
  nativeModel,
  profileId = "",
  reasoningEffort,
  inherited,
  allowReasoning,
  disabled,
  onChange,
  variant = "form",
}: {
  deviceId: string;
  agentId: string;
  providerInstanceId?: string;
  workspaceId?: string;
  sessionId?: string;
  nativeModel?: string;
  profileId?: string;
  reasoningEffort?: string;
  inherited?: ModelSelection;
  allowReasoning?: boolean;
  disabled?: boolean;
  onChange: (
    patch: Pick<RemoteAgentSelection, "nativeModel" | "reasoningEffort"> & {
      profileId: string;
    },
  ) => void;
  variant?: "compact" | "form";
}) {
  const connection = useComputerConnection(deviceId);
  const online = connection?.status === "connected" && connection.authorization !== "revoked";
  const reasoningModel =
    connection?.snapshot.agents.find((agent) => agent.id === agentId)?.customModels === false &&
    agentId !== "cursor"
      ? nativeModel || inherited?.nativeModel
      : undefined;
  const [models, setModels] = useState<RemoteModelOptions>();
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const lastRetry = useRef(0);
  useEffect(() => {
    let active = true;
    setModels(undefined);
    setFailure("");
    if (!agentId || !online) {
      setLoading(false);
      return;
    }
    const refresh = lastRetry.current !== retry;
    lastRetry.current = retry;
    setLoading(true);
    void computerRequest<RemoteModelOptions>(deviceId, "agent_models", {
      agentId,
      providerInstanceId,
      workspaceId,
      sessionId,
      reasoningModel,
      refresh,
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
  }, [
    deviceId,
    agentId,
    providerInstanceId,
    workspaceId,
    sessionId,
    reasoningModel,
    retry,
    online,
  ]);
  const profiles = models?.profiles || [];
  return (
    <ModelPicker
      variant={variant}
      inherited={inherited}
      disabled={!!disabled || !agentId || !online}
      session={{ nativeModel, profileId, reasoningEffort }}
      catalog={{
        models: models?.native || [],
        reasoningEfforts: models?.reasoningEfforts,
        allowReasoning: !!allowReasoning,
        profiles:
          profileId && !profiles.some((profile) => profile.id === profileId)
            ? [...profiles, { id: profileId, name: "当前模型配置" }]
            : profiles,
        agentName: connection?.snapshot.agents.find((agent) => agent.id === agentId)?.name,
        loading,
        error: failure,
        refresh: () => setRetry((value) => value + 1),
      }}
      patch={(patch) =>
        onChange({
          profileId: "profileId" in patch ? patch.profileId || "" : profileId,
          nativeModel: "nativeModel" in patch ? patch.nativeModel : nativeModel,
          reasoningEffort: patch.reasoningEffort,
        })
      }
    />
  );
}
