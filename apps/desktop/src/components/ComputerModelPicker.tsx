import { t as translate } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { usesCursorModelVariants } from "@lumo/protocol/reasoning-effort";
import type { RemoteAgentSelection, RemoteModelOptions } from "@lumo/protocol/remote-types";
import { modelScopeKey } from "@lumo/protocol/remote-model-catalog";
import { computerModelCatalogs, useComputerConnection } from "../lib/computer-workspace";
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
  showCustomProfiles = true,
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
  showCustomProfiles?: boolean;
  disabled?: boolean;
  onChange: (
    patch: Pick<RemoteAgentSelection, "nativeModel" | "reasoningEffort"> & {
      profileId: string;
    },
  ) => void;
  variant?: "compact" | "form";
}) {
  const connection = useComputerConnection(deviceId);
  const authorized = connection?.authorization !== "revoked";
  const online = connection?.status === "connected" && authorized;
  const reasoningModel =
    !usesCursorModelVariants(agentId) &&
    connection?.snapshot.agents.find((agent) => agent.id === agentId)?.customModels === false
      ? nativeModel || inherited?.nativeModel
      : undefined;
  const scope = { deviceId, agentId, providerInstanceId, workspaceId, sessionId, reasoningModel };
  const key = modelScopeKey(scope);
  const [state, setState] = useState<{
    key: string;
    catalog?: RemoteModelOptions;
    loading?: boolean;
    error?: string;
  }>({ key: "" });
  const [retry, setRetry] = useState(0);
  const lastRetry = useRef(0);
  useEffect(() => {
    if (!authorized || !agentId) {
      setState({ key });
      return;
    }
    let active = true;
    const refresh = lastRetry.current !== retry;
    lastRetry.current = retry;
    void computerModelCatalogs
      .restore()
      .then(async () => {
        if (!active) return;
        const cached = computerModelCatalogs.peek(scope);
        setState({ key, catalog: cached, loading: online && (refresh || !cached) });
        if (!online) return;
        const catalog = await computerModelCatalogs.load(scope, refresh);
        if (active)
          setState({ key, catalog, error: refresh || !cached ? catalog.error : undefined });
      })
      .catch((error) => {
        if (!active) return;
        const cached = computerModelCatalogs.peek(scope);
        setState({
          key,
          catalog: cached,
          error: refresh || !cached ? errorText(error) : undefined,
        });
      });
    return () => {
      active = false;
    };
  }, [key, retry, online, authorized]);
  const current = state.key === key ? state : undefined;
  const models = authorized ? (current?.catalog ?? computerModelCatalogs.peek(scope)) : undefined;
  const profiles = models?.profiles || [];
  return (
    <ModelPicker
      agentId={agentId}
      variant={variant}
      showCustomProfiles={showCustomProfiles}
      inherited={inherited}
      disabled={!!disabled || !agentId || !online}
      session={{ nativeModel, profileId, reasoningEffort }}
      catalog={{
        models: models?.native || [],
        reasoningEfforts: models?.reasoningEfforts,
        allowReasoning: !!allowReasoning,
        profiles:
          profileId && !profiles.some((profile) => profile.id === profileId)
            ? [
                ...profiles,
                { id: profileId, name: translate("当前模型配置", "Current Model Configuration") },
              ]
            : profiles,
        agentName: connection?.snapshot.agents.find((agent) => agent.id === agentId)?.name,
        loading: online && !!current?.loading,
        error: authorized ? current?.error || "" : "",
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
