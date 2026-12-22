import { useId, useRef, useState, type ReactNode } from "react";
import { Button, Checkbox, MessageFeedback, Textarea } from "@lumo/ui";
import { Check, Info, Upload } from "lucide-react";
import { useHub } from "../lib/store";
import { lumoSelection, normalizeLumoSettings, type LumoSettings } from "../lib/lumo-settings";
import {
  isCustomLumoAppearance,
  lumoAppearances,
  normalizeLumoAppearance,
} from "../lib/lumo-appearance";
import { errorText } from "../lib/bridge";
import { avatarFromFile } from "./Avatar";
import { LumoAppearanceImage } from "./LumoAppearanceImage";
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
  const [appearance, setAppearance] = useState(() => normalizeLumoAppearance(hub.lumoAppearance));
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const appearanceChanged = appearance !== normalizeLumoAppearance(hub.lumoAppearance);
  const customAppearance = isCustomLumoAppearance(appearance);
  const customAppearanceHeading = `${formId}-custom-appearance`;
  const chooseAppearance = (value: string) => {
    setAppearance(value);
    setUploadError("");
  };
  const upload = async (file: File) => {
    setUploading(true);
    setUploadError("");
    try {
      const image = await avatarFromFile(file);
      if (!isCustomLumoAppearance(image)) throw Error("图片无法用作管家形象");
      setAppearance(image);
    } catch (error) {
      setUploadError(
        error instanceof DOMException ? "无法读取图片，请选择有效的图片文件" : errorText(error),
      );
    } finally {
      setUploading(false);
    }
  };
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
  const wakeChanged = !!form.allowPluginWake !== !!hub.lumoSettings?.allowPluginWake;
  const canSave =
    !uploading && (!!agent || appearanceChanged || (wakeChanged && !form.allowPluginWake));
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
          <Button className="primary" type="submit" form={formId} disabled={!canSave}>
            保存管家设置
          </Button>
        </div>
      </div>
      <form
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSave) return;
          const saved = normalizeLumoSettings(hub.lumoSettings);
          if (!agent && wakeChanged && !form.allowPluginWake) {
            const settings = { ...saved, allowPluginWake: false };
            hub.update({ lumoAppearance: appearance, lumoSettings: settings });
            setForm(settings);
            try {
              await hub.save();
              hub.notify("已关闭插件唤醒");
            } catch (error) {
              hub.notify(errorText(error));
            }
            return;
          }
          if (
            !agent ||
            (appearanceChanged &&
              JSON.stringify(normalizeLumoSettings(form)) === JSON.stringify(saved))
          ) {
            hub.update({ lumoAppearance: appearance });
            try {
              await hub.save();
              hub.notify("已保存管家形象");
            } catch (error) {
              hub.notify(errorText(error));
            }
            return;
          }
          const next = { ...form, agentId: selected };
          const settings = normalizeLumoSettings(next);
          const selection = lumoSelection(next);
          const changed =
            JSON.stringify(lumoSelection(settings)) !== JSON.stringify(lumoSelection(saved));
          hub.update({
            lumoAppearance: appearance,
            lumoSettings: settings,
            ...(changed && {
              sessions: hub.sessions.map((s) =>
                s.kind === "lumo" ? { ...s, ...selection, nativeIds: {} } : s,
              ),
            }),
          });
          setForm(settings);
          try {
            await hub.save();
            hub.notify("已保存，下次执行生效");
          } catch (error) {
            hub.notify(errorText(error));
          }
        }}
      >
        <fieldset className="lumo-appearance" disabled={uploading}>
          <legend>管家形象</legend>
          <div className="lumo-appearance-options">
            {lumoAppearances.map(({ id, label }) => (
              <Button
                key={id}
                type="button"
                className="lumo-appearance-option"
                aria-pressed={appearance === id}
                onClick={() => chooseAppearance(id)}
              >
                <LumoAppearanceImage appearance={id} />
                <span>{label}</span>
                {appearance === id && <Check size={13} aria-hidden="true" />}
              </Button>
            ))}
          </div>
          <section className="lumo-appearance-upload" aria-labelledby={customAppearanceHeading}>
            <h3 id={customAppearanceHeading}>自定义形象</h3>
            <div className="lumo-appearance-upload-row">
              {customAppearance && (
                <img
                  className="lumo-appearance-custom-preview"
                  src={appearance}
                  alt="自定义形象预览"
                />
              )}
              <div className="lumo-appearance-upload-details">
                <div className="lumo-appearance-upload-actions">
                  <Button
                    type="button"
                    className="secondary"
                    loading={uploading}
                    onClick={() => fileInput.current?.click()}
                  >
                    <Upload size={14} aria-hidden="true" />
                    {customAppearance ? "更换图片" : "上传图片"}
                  </Button>
                  {customAppearance && (
                    <span className="form-hint" role="status">
                      {appearanceChanged ? "保存后生效" : "当前使用"}
                    </span>
                  )}
                </div>
                <span className="form-hint">PNG、JPEG、WebP 或 GIF，最大 5 MB</span>
              </div>
            </div>
          </section>
          <input
            ref={fileInput}
            hidden
            type="file"
            aria-label="上传管家形象"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void upload(file);
            }}
          />
          {uploadError && <MessageFeedback>{uploadError}</MessageFeedback>}
        </fieldset>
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
            value={form.permissionMode || hub.defaultPermissionMode || "auto"}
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
                disabled={!agent && !form.allowPluginWake}
                onChange={(event) => patch({ allowPluginWake: event.target.checked })}
              />
              允许插件唤醒 Lumo 管家自动处理事件
            </label>
            <SettingsHelp label="插件唤醒说明">
              已授权插件可以推送静默卡片。开启后允许插件唤醒管家；关闭后，尚未开始的插件唤醒会从队列移除。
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
