import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { useId } from "react";
import { Plus } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { useHub } from "../lib/store";
import { instanceAgent, supportsInstances } from "../lib/provider-instances";
import {
  applyLaunchModelPatch,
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
  a2a,
  onAccount,
  onModel,
}: {
  agent?: Agent;
  choice: LaunchSelection;
  onChange: (choice: LaunchSelection) => void;
  detected: { agent: Agent; detection: Detection }[];
  status: LaunchStatus;
  busy: boolean;
  a2a: {
    active: boolean;
    agents: Agent[];
    selectedId: string;
    hint: string;
    onSelect: (id: string) => void;
    onAdd: () => void;
  };
  onAccount: () => void;
  onModel: (choice: LaunchSelection) => void;
}) {
  const s = useHub();
  const tabsId = useId();
  const selectedDetection = detected.find(({ agent }) => agent.id === choice.agentId)?.detection;
  const installed = selectedDetection?.installed;
  const mode = a2a.active ? "a2a" : choice.profileId ? "api" : "account";
  const tabs = [
    ["account", translate("沿用 Agent 账号", "Use agent account")],
    ["api", translate("我已有 API Key", "I have an API key")],
    ["a2a", "A2A Agent"],
  ] as const;
  let scopedAgent: Agent | undefined = agent;
  try {
    if (agent) scopedAgent = instanceAgent(agent, s.providerInstances, choice.providerInstanceId);
  } catch {
    scopedAgent = undefined;
  }
  const useApi = () => {
    if (choice.profileId) {
      onChange(choice);
      return;
    }
    const compatible = supportsCustomModel(agent?.protocol)
      ? agent
      : detected.find((item) => supportsCustomModel(item.agent.protocol))?.agent;
    const claude = s.agents.find((item) => item.id === "claude");
    const target = compatible || (detected.length ? agent : claude);
    onChange({ agentId: target?.id ?? choice.agentId, profileId: s.profiles[0]?.id || "__new__" });
  };
  const changeAgent = (agentId: string) => onChange({ agentId, profileId: choice.profileId });
  return (
    <div className="setup-connection">
      <div
        className="lumo-segmented"
        role="tablist"
        aria-label={translate("模型连接方式", "Model connection")}
      >
        {tabs.map(([value, label], index) => (
          <Button
            key={value}
            id={`${tabsId}-${value}`}
            type="button"
            role="tab"
            aria-controls={`${tabsId}-${value}-panel`}
            aria-selected={mode === value}
            tabIndex={mode === value ? 0 : -1}
            disabled={busy}
            onClick={() => {
              if (value === mode) return;
              if (value === "a2a") a2a.onSelect(a2a.selectedId);
              else if (value === "api") useApi();
              else onChange({ ...choice, profileId: "" });
            }}
            onKeyDown={(event) => {
              const offset = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
              const next =
                event.key === "Home"
                  ? tabs[0]
                  : event.key === "End"
                    ? tabs[tabs.length - 1]
                    : offset
                      ? tabs[(index + offset + tabs.length) % tabs.length]
                      : undefined;
              if (!next) return;
              event.preventDefault();
              document.getElementById(`${tabsId}-${next[0]}`)?.focus();
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="setup-connection-panels">
        <div className="setup-connection-flow" inert={a2a.active}>
          <DetectedAgents
            detected={detected}
            selectedId={choice.agentId}
            selectedNeedsLogin={status.state === "login"}
            busy={busy}
            onSelect={changeAgent}
          />
          <label>
            {translate("执行工具", "Execution tool")}
            <Select
              label={translate("选择接入的 Agent", "Choose an agent to connect")}
              value={selectedDetection ? choice.agentId : ""}
              placeholder={translate("暂无可选 Agent", "No agents available")}
              disabled={busy || !detected.length}
              options={detected.map(({ agent, detection }) => ({
                value: agent.id,
                label:
                  agent.name +
                  (!detection.installed && detection.desktopBundle
                    ? translate(" · 已找到桌面版", " · Desktop app found")
                    : ""),
              }))}
              onValueChange={changeAgent}
            />
          </label>
          <div className="setup-connection-panels">
            <div
              className="setup-connection-fields"
              id={`${tabsId}-account-panel`}
              role="tabpanel"
              aria-labelledby={`${tabsId}-account`}
              inert={mode !== "account"}
            >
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
                <ModelPicker
                  agent={scopedAgent}
                  session={choice}
                  disabled={busy}
                  variant="form"
                  patch={(patch) => onChange(applyLaunchModelPatch(choice, patch))}
                />
              )}
            </div>
            <div
              className="setup-connection-fields"
              id={`${tabsId}-api-panel`}
              role="tabpanel"
              aria-labelledby={`${tabsId}-api`}
              inert={mode !== "api"}
            >
              <label>
                {translate("模型配置", "Model configuration")}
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
            </div>
          </div>
          {detected.length > 0 && (
            <div className="setup-hint-space">
              {status.state !== "login" && !canStartLaunch(status) && (
                <p className="setup-hint" role="status">
                  {status.reason}
                </p>
              )}
            </div>
          )}
        </div>
        <div
          className="setup-connection-fields"
          id={`${tabsId}-a2a-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-a2a`}
          inert={!a2a.active}
        >
          <label>
            A2A Agent
            <Select
              label={translate("选择 A2A Agent", "Choose an A2A Agent")}
              value={a2a.selectedId}
              placeholder={translate("暂无 A2A Agent", "No A2A agents available")}
              disabled={busy || !a2a.agents.length}
              options={a2a.agents.map((agent) => ({ value: agent.id, label: agent.name }))}
              onValueChange={a2a.onSelect}
            />
          </label>
          <Button className="secondary" disabled={busy} onClick={a2a.onAdd}>
            <Plus size={14} />
            {translate("添加 A2A Agent", "Add A2A Agent")}
          </Button>
          {a2a.hint && (
            <p className="setup-hint" role="status">
              {a2a.hint}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
