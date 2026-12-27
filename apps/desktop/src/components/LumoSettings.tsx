import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { t as translate, useLocale } from "../lib/i18n";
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
  const locale = useLocale();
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
      if (!isCustomLumoAppearance(image))
        throw Error(
          translate("图片无法用作管家形象", "This image cannot be used as the assistant avatar."),
        );
      setAppearance(image);
    } catch (error) {
      setUploadError(
        error instanceof DOMException
          ? translate(
              "无法读取图片，请选择有效的图片文件",
              "Could not read the image. Select a valid image file.",
            )
          : errorText(error),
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
          <h1>{translate("Lumo 管家", "Lumo Assistant")}</h1>
          <SettingsHelp
            label={translate("管家工作方式说明", "Description of how the housekeeper works")}
          >
            {translate(
              "管家直接处理问答和简单操作；需要独立执行时，按目标安排会话或任务。",
              "Lumo Assistant handles questions and simple actions directly. It starts a session or task when work needs a separate run.",
            )}
          </SettingsHelp>
        </div>
        <div className="heading-actions lumo-settings-save">
          <Button className="primary" type="submit" form={formId} disabled={!canSave}>
            {translate("保存管家设置", "Save housekeeper settings")}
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
              hub.notify(translate("已关闭插件唤醒", "Plugin wake-ups turned off"));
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
              hub.notify(translate("已保存管家形象", "Assistant avatar saved"));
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
            hub.notify(translate("已保存，下次执行生效", "Saved. Changes apply on the next run."));
          } catch (error) {
            hub.notify(errorText(error));
          }
        }}
      >
        <fieldset className="lumo-appearance" disabled={uploading}>
          <legend>{translate("管家形象", "Assistant avatar")}</legend>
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
            <h3 id={customAppearanceHeading}>{translate("自定义形象", "Custom avatar")}</h3>
            <div className="lumo-appearance-upload-row">
              {customAppearance && (
                <img
                  className="lumo-appearance-custom-preview"
                  src={appearance}
                  alt={translate("自定义形象预览", "Custom Image Preview")}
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
                    {customAppearance
                      ? translate("更换图片", "Replace Pictures")
                      : translate("上传图片", "Upload pictures")}
                  </Button>
                  {customAppearance && (
                    <span className="form-hint" role="status">
                      {appearanceChanged
                        ? translate("保存后生效", "Takes effect after saving")
                        : translate("当前使用", "Current Use")}
                    </span>
                  )}
                </div>
                <span className="form-hint">
                  {translate(
                    "PNG、JPEG、WebP 或 GIF，最大 5 MB",
                    "PNG, JPEG, WebP, or GIF, up to 5 MB in size.",
                  )}
                </span>
              </div>
            </div>
          </section>
          <input
            ref={fileInput}
            hidden
            type="file"
            aria-label={translate("上传管家形象", "Upload assistant avatar")}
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
          {translate("管家使用的 Agent", "Agent Used by Manager.")}
          <Select
            label={translate("管家 Agent", "Lumo Assistant")}
            value={selected}
            placeholder={
              installedAgents.length
                ? translate("选择已安装的 Agent", "Choose an installed Agent.")
                : translate("暂无已安装的 Agent", "No Agent installed")
            }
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
          {translate("执行权限", "Execute Permissions")}
          <SelectField
            aria-label={translate("管家执行权限", "Assistant permissions")}
            value={form.permissionMode || hub.defaultPermissionMode || "auto"}
            onChange={(event) =>
              patch({ permissionMode: event.target.value as LumoSettings["permissionMode"] })
            }
          >
            <option value="auto">{translate("自动审批", "Auto-approve")}</option>
            <option value="ask">{translate("逐次询问", "Is sequentially asking")}</option>
            <option value="full">{translate("完全访问", "Full access")}</option>
          </SelectField>
        </label>
        <div className="lumo-settings-label">
          <label className="lumo-checkbox-row">
            <Checkbox
              checked={!!form.confirmDispatch}
              onChange={(event) => patch({ confirmDispatch: event.target.checked })}
            />
            {translate("每次派发前确认", "Confirm before each dispatch")}
          </label>
          <SettingsHelp
            label={translate("派发确认说明", "Confirmation instructions for dispatching")}
          >
            {translate(
              "开启后，创建并启动任务或独立执行会话前会请你确认。执行权限为「逐次询问」时，派发和继续工作也会按权限弹出审批。",
              'After enabling, you will be prompted to confirm creating and starting tasks or independent sessions. Execution permissions of "ask sequentially" will also prompt for approval when dispatching and continuing work.',
            )}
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
              {translate(
                "允许插件唤醒 Lumo 管家自动处理事件",
                "Let plugins wake Lumo Assistant for events",
              )}
            </label>
            <SettingsHelp label={translate("插件唤醒说明", "Plugin wake-up instructions")}>
              {translate(
                "已授权插件可以推送静默卡片。开启后允许插件唤醒管家；关闭后，尚未开始的插件唤醒会从队列移除。",
                "Authorized plugins can post quiet cards. This setting lets them wake Lumo Assistant. Turning it off removes queued plugin wake-ups that have not started.",
              )}
            </SettingsHelp>
          </div>
          {pushPlugins.length > 0 && (
            <p className="lumo-settings-hint">
              {translate("已授权插件：", "Authorized plugins:")}
              {pushPlugins
                .map(
                  (plugin) =>
                    officialPluginMetadata(locale, plugin.id, plugin.manifest).name || plugin.id,
                )
                .join(translate("、", ", "))}
            </p>
          )}
        </div>
        <label>
          {translate("管家的工作偏好", "Assistant work preferences")}
          <Textarea
            aria-label={translate("管家工作偏好", "Assistant work preferences")}
            rows={3}
            maxLength={4000}
            value={form.instructions || ""}
            placeholder={translate(
              "例如：补充要求沿用原任务，多角色分工先确认角色，交付时附上验证结果。",
              "For example, the supplement requires that the original mandate be followed, with multi-role division of labour identifying roles and delivery accompanied by validation results.",
            )}
            onChange={(event) => patch({ instructions: event.target.value })}
          />
        </label>
        <div className="lumo-settings-label lumo-settings-section-heading">
          <h3>{translate("可自动选派的角色", "Roles available for automatic assignment")}</h3>
          <SettingsHelp label={translate("角色选派说明", "Role Selection Description")}>
            {translate(
              "复用角色的职责、Agent、模型与思考深度。在左侧「团队角色」中管理角色职责与模型，说明擅长的任务与复杂度，管家据此选派。",
              "Reuse the roles' responsibilities, agents, models, and depth of thought. Manage roles' responsibilities and models on the left side, specifying tasks and complexity. The assistant selects based on this.",
            )}
          </SettingsHelp>
        </div>
        <label className="lumo-checkbox-row">
          <Checkbox
            checked={form.roleIds === undefined}
            onChange={(event) => patch({ roleIds: event.target.checked ? undefined : [] })}
          />
          {translate("使用所有可自动调用的角色", "Use all automatically callable roles.")}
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
                      translate("默认模型", "Default Model")}
                    {r.automaticPaused
                      ? translate(" · 自动调用已暂停", " · Auto-call is paused")
                      : ""}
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
