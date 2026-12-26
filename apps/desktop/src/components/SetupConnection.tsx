import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { useId, useState } from "react";
import { Plus } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { useHub } from "../lib/store";
import { instanceAgent, supportsInstances } from "../lib/provider-instances";
import {
  canStartLaunch,
  supportsCustomModel,
  type LaunchSelection,
  type LaunchStatus,
} from "../lib/launch-selection";
import { ModelPicker } from "./ModelPicker";
import { ProviderInstancePicker } from "./ProviderAccounts";
import { Select } from "./Select";
import { DetectedAgents } from "./DetectedAgents";

export function SetupConnection({
  agent,
  choice,
  onChange,
  detected,
  status,
  busy,
  onInstall,
  onAccount,
  onModel,
}: {
  agent?: Agent;
  choice: LaunchSelection;
  onChange: (choice: LaunchSelection) => void;
  detected: { agent: Agent; detection: Detection }[];
  status: LaunchStatus;
  busy: boolean;
  onInstall: (agentId?: string) => void;
  onAccount: () => void;
  onModel: (choice: LaunchSelection) => void;
}) {
  const s = useHub();
  const [modelsOpen, setModelsOpen] = useState(false);
  const tabsId = useId();
  const installed = detected.some(({ agent }) => agent.id === choice.agentId);
  const api = !!choice.profileId;
  const mode = api ? "api" : "account";
  let scopedAgent: Agent | undefined = agent;
  try {
    if (agent) scopedAgent = instanceAgent(agent, s.providerInstances, choice.providerInstanceId);
  } catch {
    scopedAgent = undefined;
  }
  const useApi = () => {
    const compatible = supportsCustomModel(agent?.protocol)
      ? agent
      : detected.find((item) => supportsCustomModel(item.agent.protocol))?.agent;
    const claude = s.agents.find((item) => item.id === "claude");
    if (!compatible && detected.length) {
      onInstall(claude?.id);
      return;
    }
    const target = compatible || claude;
    const next = target
      ? { agentId: target.id, profileId: s.profiles[0]?.id || "__new__" }
      : choice;
    if (target) onChange(next);
    if (!s.profiles.length) onModel(next);
  };
  return (
    <div className="setup-connection">
      <DetectedAgents
        detected={detected}
        selectedId={choice.agentId}
        selectedNeedsLogin={status.state === "login"}
        busy={busy}
        onSelect={(agentId) => onChange({ agentId, profileId: "" })}
      />
      <label>
        {translate("执行工具", "Execution tool")}
        <Select
          label={translate("选择接入的 Agent", "Choose an agent to connect")}
          value={installed ? choice.agentId : ""}
          placeholder={translate("暂无可选 Agent", "No agents available")}
          disabled={busy || !detected.length}
          options={detected.map(({ agent }) => ({ value: agent.id, label: agent.name }))}
          onValueChange={(agentId) => onChange({ agentId, profileId: "" })}
        />
      </label>
      <div
        className="lumo-segmented"
        role="tablist"
        aria-label={translate("模型连接方式", "Model connection")}
      >
        {(
          [
            ["account", translate("沿用 Agent 账号", "Use the agent account")],
            ["api", translate("我已有 API Key", "I have an API key")],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            id={`${tabsId}-${value}`}
            type="button"
            role="tab"
            aria-controls={`${tabsId}-panel`}
            aria-selected={mode === value}
            tabIndex={mode === value ? 0 : -1}
            disabled={busy}
            onClick={() => {
              if (value === mode) return;
              if (value === "api") useApi();
              else onChange({ ...choice, profileId: "" });
            }}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next =
                event.key === "Home" || (event.key !== "End" && value === "api")
                  ? "account"
                  : "api";
              document.getElementById(`${tabsId}-${next}`)?.focus();
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <div
        className="setup-connection-fields"
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${mode}`}
      >
        {api ? (
          <>
            <label>
              {translate("模型配置", "Model Configuration")}
              <Select
                label={translate("选择已有模型配置", "Choose an existing model configuration")}
                value={choice.profileId}
                disabled={busy}
                options={[
                  {
                    value: "__new__",
                    label: translate("请选择或添加模型", "Choose or add a model"),
                  },
                  ...s.profiles.map((profile) => ({ value: profile.id, label: profile.name })),
                ]}
                onValueChange={(profileId) =>
                  onChange({ ...choice, profileId, nativeModel: undefined })
                }
              />
            </label>
            <Button className="secondary" disabled={busy} onClick={() => onModel(choice)}>
              <Plus size={14} />
              {s.profiles.some((p) => p.id === choice.profileId)
                ? translate("编辑模型配置", "Edit model configuration")
                : translate("添加模型配置", "Add model configuration")}
            </Button>
          </>
        ) : (
          <>
            {supportsInstances(agent) && (
              <ProviderInstancePicker
                agent={agent}
                value={choice.providerInstanceId}
                disabled={busy}
                label={translate("本次使用的账号", "Account for this connection")}
                onChange={(providerInstanceId) =>
                  onChange({ ...choice, providerInstanceId, nativeModel: undefined })
                }
                onManage={onAccount}
              />
            )}
            {installed && (
              <details onToggle={(event) => setModelsOpen(event.currentTarget.open)}>
                <summary>{translate("选择模型（可选）", "Choose a model (optional)")}</summary>
                {modelsOpen && (
                  <ModelPicker
                    agent={scopedAgent}
                    session={choice}
                    disabled={busy}
                    variant="form"
                    patch={(patch) => onChange({ ...choice, ...patch })}
                  />
                )}
              </details>
            )}
          </>
        )}
      </div>
      {detected.length > 0 && status.state !== "login" && !canStartLaunch(status) && (
        <p className="setup-hint" role="status">
          {status.reason}
        </p>
      )}
    </div>
  );
}
