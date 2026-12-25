import { Button } from "@lumo/ui";
import { useState } from "react";
import { Plus } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { useHub } from "../lib/store";
import { instanceAgent, supportsInstances } from "../lib/provider-instances";
import {
  inspectLaunchSelection,
  supportsCustomModel,
  type LaunchSelection,
} from "../lib/launch-selection";
import { ModelPicker } from "./ModelPicker";
import { ProviderInstancePicker } from "./ProviderAccounts";
import { Select } from "./Select";
import { DetectedAgents } from "./DetectedAgents";

export function SetupConnection({
  choice,
  onChange,
  accountDetection,
  busy,
  onRefresh,
  onInstall,
  onAccount,
  onModel,
  onA2a,
}: {
  choice: LaunchSelection;
  onChange: (choice: LaunchSelection) => void;
  accountDetection?: Detection;
  busy: boolean;
  onRefresh: () => void;
  onInstall: () => void;
  onAccount: () => void;
  onModel: () => void;
  onA2a: () => void;
}) {
  const s = useHub();
  const [modelsOpen, setModelsOpen] = useState(false);
  const agent = s.agents.find((item) => item.id === choice.agentId);
  const status = inspectLaunchSelection(s, choice, accountDetection);
  const installed = s.detections.some((item) => item.id === choice.agentId && item.installed);
  const api = !!choice.profileId;
  let scopedAgent: Agent | undefined = agent;
  try {
    if (agent) scopedAgent = instanceAgent(agent, s.providerInstances, choice.providerInstanceId);
  } catch {
    scopedAgent = undefined;
  }
  const useApi = () => {
    const compatible = supportsCustomModel(agent?.protocol)
      ? agent
      : s.agents.find(
          (item) =>
            supportsCustomModel(item.protocol) &&
            s.detections.some((d) => d.id === item.id && d.installed),
        ) || s.agents.find((item) => item.id === "claude");
    if (compatible) onChange({ agentId: compatible.id, profileId: s.profiles[0]?.id || "__new__" });
    if (!s.profiles.length) onModel();
  };
  return (
    <div className="setup-connection">
      <DetectedAgents
        agents={s.agents}
        detections={s.detections}
        selectedId={choice.agentId}
        busy={busy}
        onSelect={(agentId) => onChange({ agentId, profileId: "" })}
        onRefresh={onRefresh}
      />
      <label>
        执行工具
        <Select
          label="选择接入的 Agent"
          value={choice.agentId}
          disabled={busy}
          options={s.agents.map((item) => ({
            value: item.id,
            label:
              item.name +
              (s.detections.some((d) => d.id === item.id && d.installed) ? " · 已检测到" : ""),
          }))}
          onValueChange={(agentId) => onChange({ agentId, profileId: "" })}
        />
      </label>
      {agent?.protocol !== "a2a" && (
        <>
          <div className="setup-connection-modes" role="group" aria-label="模型连接方式">
            <Button
              className={!api ? "secondary active" : "text-button"}
              disabled={busy}
              aria-pressed={!api}
              onClick={() => onChange({ ...choice, profileId: "" })}
            >
              沿用 Agent 账号
            </Button>
            <Button
              className={api ? "secondary active" : "text-button"}
              disabled={busy}
              aria-pressed={api}
              onClick={useApi}
            >
              我已有 API Key
            </Button>
          </div>
          {api ? (
            <>
              <p className="setup-hint">
                模型负责生成内容，执行工具负责读写文件和调用工具。自定义 API 通过 Codex 或 Claude
                Code 接入。
              </p>
              <label>
                模型配置
                <Select
                  label="选择已有模型配置"
                  value={choice.profileId}
                  disabled={busy}
                  options={[
                    { value: "__new__", label: "请选择或添加模型" },
                    ...s.profiles.map((profile) => ({ value: profile.id, label: profile.name })),
                  ]}
                  onValueChange={(profileId) =>
                    onChange({ ...choice, profileId, nativeModel: undefined })
                  }
                />
              </label>
              <Button className="secondary" disabled={busy} onClick={onModel}>
                <Plus size={14} />
                {s.profiles.some((p) => p.id === choice.profileId)
                  ? "编辑模型配置"
                  : "添加模型配置"}
              </Button>
            </>
          ) : (
            <>
              {supportsInstances(agent) && (
                <ProviderInstancePicker
                  agent={agent}
                  value={choice.providerInstanceId}
                  disabled={busy}
                  label="本次使用的账号"
                  onChange={(providerInstanceId) =>
                    onChange({ ...choice, providerInstanceId, nativeModel: undefined })
                  }
                  onManage={onAccount}
                />
              )}
              <p className="setup-hint">沿用所选 Agent 的登录和模型，无需额外填写 API Key。</p>
              {installed && (
                <details onToggle={(event) => setModelsOpen(event.currentTarget.open)}>
                  <summary>选择模型（可选）</summary>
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
        </>
      )}
      <p className="setup-hint" role="status">
        {status.reason}
      </p>
      <div className="setup-secondary-actions">
        {!installed && agent?.protocol !== "a2a" && (
          <Button className="text-button" disabled={busy} onClick={onInstall}>
            安装 {agent?.name || "Agent"}
          </Button>
        )}
        {installed && !api && supportsInstances(agent) && (
          <Button className="text-button" disabled={busy} onClick={onAccount}>
            连接或管理账号
          </Button>
        )}
        <Button className="text-button" disabled={busy} onClick={onA2a}>
          其他连接方式 · A2A
        </Button>
      </div>
    </div>
  );
}
