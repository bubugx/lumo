import { useId, useState, type ReactNode } from "react";
import { Button, Checkbox, Textarea } from "@lumo/ui";
import { Info } from "lucide-react";
import { useHub } from "../lib/store";
import { lumoSelection, normalizeLumoSettings, type LumoSettings } from "../lib/lumo-settings";
import { ModelPicker } from "./ModelPicker";
import { ProviderInstancePicker } from "./ProviderAccounts";
import { Select, SelectField } from "./Select";
import { ToolIconButton } from "./Tooltip";
import "./LumoTasks.less";

function SettingsHelp({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ToolIconButton
      className="icon-button lumo-settings-help"
      tooltip={label}
      tooltipContent={children}
      tooltipSide="right"
      tooltipOpenOnClick
    >
      <Info size={14} aria-hidden="true" />
    </ToolIconButton>
  );
}

export function LumoSettingsPanel() {
  const hub = useHub();
  const formId = useId();
  const [form, setForm] = useState<LumoSettings>(() => normalizeLumoSettings(hub.lumoSettings));
  const patch = (next: Partial<LumoSettings>) => {
    setForm((v) => ({ ...v, ...next }));
  };
  const installedAgents = hub.agents.filter(
    (a) => a.protocol !== "a2a" && hub.detections.some((d) => d.id === a.id && d.installed),
  );
  const requestedAgentId =
    form.agentId || hub.sessions.find((s) => s.kind === "lumo")?.agentId || installedAgents[0]?.id;
  const agent = installedAgents.find((a) => a.id === requestedAgentId);
  const selected = agent?.id || "";
  const roles = hub.roles.filter((r) => !r.archivedAt);
  const pushPlugins = hub.plugins.filter(
    (plugin) => plugin.enabled && plugin.manifest.permissions.includes("concierge.push"),
  );
  return (
    <section className="lumo-settings-panel">
      <div className="settings-heading">
        <div className="lumo-settings-title">
          <h1>Lumo 管家</h1>
          <SettingsHelp label="管家工作方式说明">
            管家直接处理问答和简单操作；需要独立执行时，按目标安排会话或任务。
          </SettingsHelp>
        </div>
        <div className="heading-actions lumo-settings-save">
          <Button className="primary" type="submit" form={formId} disabled={!agent}>
            保存管家设置
          </Button>
        </div>
      </div>
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!agent) return;
          hub.update({
            lumoSettings: normalizeLumoSettings({ ...form, agentId: selected }),
            sessions: hub.sessions.map((s) =>
              s.kind === "lumo"
                ? { ...s, ...lumoSelection({ ...form, agentId: selected }), nativeIds: {} }
                : s,
            ),
          });
          useHub.getState().notify("已保存，下次执行生效");
        }}
      >
        <label>
          管家使用的 Agent
          <Select
            label="管家 Agent"
            value={selected}
            placeholder={installedAgents.length ? "选择已安装的 Agent" : "暂无已安装的 Agent"}
            options={installedAgents.map((a) => ({ value: a.id, label: a.name }))}
            onValueChange={(agentId) =>
              patch({
                agentId,
                profileId: "",
                nativeModel: undefined,
                reasoningEffort: undefined,
                providerInstanceId: undefined,
              })
            }
          />
        </label>
        <ProviderInstancePicker
          agent={agent}
          value={form.providerInstanceId}
          disabled={!agent}
          onChange={(providerInstanceId) => patch({ providerInstanceId })}
        />
        <ModelPicker
          variant="form"
          agent={agent ? { ...agent, instanceId: form.providerInstanceId } : undefined}
          session={form}
          disabled={!agent}
          patch={(data) => patch(data)}
        />
        <label>
          执行权限
          <SelectField
            aria-label="管家执行权限"
            value={form.permissionMode || "auto"}
            onChange={(event) =>
              patch({ permissionMode: event.target.value as LumoSettings["permissionMode"] })
            }
          >
            <option value="auto">自动审批</option>
            <option value="ask">逐次询问</option>
            <option value="full">完全访问</option>
          </SelectField>
        </label>
        <div className="lumo-settings-label">
          <label className="lumo-checkbox-row">
            <Checkbox
              checked={!!form.confirmDispatch}
              onChange={(event) => patch({ confirmDispatch: event.target.checked })}
            />
            每次派发前确认
          </label>
          <SettingsHelp label="派发确认说明">
            开启后，创建并启动任务或独立执行会话前会请你确认。执行权限为「逐次询问」时，派发和继续工作也会按权限弹出审批。
          </SettingsHelp>
        </div>
        <div className="lumo-settings-group">
          <div className="lumo-settings-label">
            <label className="lumo-checkbox-row">
              <Checkbox
                checked={!!form.allowPluginWake}
                onChange={(event) => patch({ allowPluginWake: event.target.checked })}
              />
              允许插件唤醒 Lumo 管家自动处理事件
            </label>
            <SettingsHelp label="插件唤醒说明">
              关闭时仅允许已授权插件向管家推送静默动态卡片（不消耗模型 Token）；开启后，声明
              concierge.push 权限且已启用的插件可唤醒管家按当前权限自动处理外部事件。
            </SettingsHelp>
          </div>
          {pushPlugins.length > 0 && (
            <p className="lumo-settings-hint">
              已授权插件：
              {pushPlugins.map((plugin) => plugin.manifest.name || plugin.id).join("、")}
            </p>
          )}
        </div>
        <label>
          管家的工作偏好
          <Textarea
            aria-label="管家工作偏好"
            rows={3}
            maxLength={4000}
            value={form.instructions || ""}
            placeholder="例如：补充要求沿用原任务，多角色分工先确认角色，交付时附上验证结果。"
            onChange={(event) => patch({ instructions: event.target.value })}
          />
        </label>
        <div className="lumo-settings-label lumo-settings-section-heading">
          <h3>可自动选派的角色</h3>
          <SettingsHelp label="角色选派说明">
            复用角色的职责、Agent、模型与思考深度。在左侧「团队角色」中管理角色职责与模型，说明擅长的任务与复杂度，管家据此选派。
          </SettingsHelp>
        </div>
        <label className="lumo-checkbox-row">
          <Checkbox
            checked={form.roleIds === undefined}
            onChange={(event) => patch({ roleIds: event.target.checked ? undefined : [] })}
          />
          使用所有可自动调用的角色
        </label>
        {form.roleIds !== undefined && (
          <div className="lumo-role-pool">
            {roles.map((r) => (
              <label key={r.id} className="lumo-checkbox-row">
                <Checkbox
                  checked={form.roleIds?.includes(r.id) || false}
                  disabled={!!r.automaticPaused}
                  onChange={(event) =>
                    patch({
                      roleIds: event.target.checked
                        ? [...(form.roleIds || []), r.id]
                        : form.roleIds?.filter((id) => id !== r.id),
                    })
                  }
                />
                <span>
                  {r.name}
                  <small>
                    {hub.agents.find((a) => a.id === r.agentId)?.name} ·{" "}
                    {r.nativeModel ||
                      hub.profiles.find((p) => p.id === r.profileId)?.name ||
                      "默认模型"}
                    {r.automaticPaused ? " · 自动调用已暂停" : ""}
                  </small>
                </span>
              </label>
            ))}
          </div>
        )}
      </form>
    </section>
  );
}
