import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { Eye, EyeOff, Save, ShieldCheck } from "lucide-react";
import { useHub } from "../lib/store";
import { call, errorText } from "../lib/bridge";
import type { Profile } from "../lib/types";
import { Modal } from "./Modal";
import { Select, SelectField } from "./Select";
import { modelInterfaces, modelProtocols, type ModelEndpoints } from "./ModelRecommendations";

export function ModelProfileForm({
  profile,
  endpoints,
  onClose,
  onSaved,
  className,
  overlayClassName,
}: {
  profile: Profile;
  endpoints?: ModelEndpoints;
  onClose: () => void;
  onSaved?: (profileId: string) => void;
  className?: string;
  overlayClassName?: string;
}) {
  const s = useHub();
  const [form, setForm] = useState(profile);
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyLoading, setKeyLoading] = useState(profile.hasKey);
  useEffect(() => {
    let alive = true;
    if (profile.hasKey)
      void call<string>("load_model_key", { profileId: profile.id })
        .then((value) => {
          if (alive) setKey(value);
        })
        .catch(() => {
          if (alive)
            setError(
              translate(
                "已配置密钥，但读取失败，请重新打开或输入新密钥",
                "The key has been configured, but reading failed. Please reopen or enter a new key",
              ),
            );
        })
        .finally(() => {
          if (alive) setKeyLoading(false);
        });
    return () => {
      alive = false;
    };
  }, [profile.id, profile.hasKey]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal
      title={
        s.profiles.some((item) => item.id === profile.id)
          ? translate("编辑模型配置", "Edit model configuration")
          : translate("添加模型配置", "Add model configuration")
      }
      onClose={onClose}
      className={className}
      overlayClassName={overlayClassName}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void (async () => {
            setBusy(true);
            setError("");
            try {
              const url = new URL(form.baseUrl);
              if (!["https:", "http:"].includes(url.protocol))
                throw Error(
                  translate("地址必须使用 HTTP(S)", "Management Address must use HTTP(S)."),
                );
              if (!profile.hasKey && !key)
                throw Error(translate("请填写 API Key", "Please fill in API Key"));
              if (key) await call("save_model_key", { profileId: form.id, key });
              s.update({
                profiles: [
                  ...s.profiles.filter((p) => p.id !== form.id),
                  { ...form, hasKey: !!key || profile.hasKey },
                ],
              });
              await s.save();
              onSaved?.(form.id);
              onClose();
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        <label>
          {translate("配置名称", "Configuration Name")}
          <UiInput
            required
            value={form.name}
            placeholder={translate(
              "例如：我的 OpenAI / 公司网关",
              "For example: My OpenAI / Corporate Gateway",
            )}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        {endpoints ? (
          <label>
            {translate("供应商接口", "Vendor interface")}
            <Select
              label={translate("供应商接口", "Vendor interface")}
              value={form.protocol}
              options={modelProtocols
                .filter((protocol) => endpoints[protocol])
                .map((value) => ({ value, label: modelInterfaces[value] }))}
              onValueChange={(value) => {
                const protocol = value as Profile["protocol"];
                setForm({ ...form, protocol, baseUrl: endpoints[protocol] ?? "" });
              }}
            />
          </label>
        ) : (
          <details className="model-advanced">
            <summary>{translate("高级设置", "Advanced Settings")}</summary>
            <label>
              {translate("供应商接口", "Vendor interface")}
              <SelectField
                value={form.protocol}
                onChange={(e) =>
                  setForm({
                    ...form,
                    protocol: e.target.value as Profile["protocol"],
                  })
                }
              >
                <option value="auto">
                  {translate("自动识别（推荐）", "Automatically detect (recommended)")}
                </option>
                <option value="responses">OpenAI Responses</option>
                <option value="anthropic">Anthropic Messages</option>
                <option value="openai">OpenAI Chat Completions</option>
              </SelectField>
            </label>
            <p className="form-hint">
              {translate(
                "自动识别失败时再手动选择。",
                "Management Manually select when automatic identification fails.",
              )}
            </p>
          </details>
        )}
        <label>
          Base URL
          <UiInput
            required
            type="url"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
          />
        </label>
        <label>
          {translate("模型 ID", "Model ID")}
          <UiInput
            required
            value={form.model}
            placeholder={translate(
              "填写供应商实际支持的模型 ID",
              "Management Fill in the actual supported model ID by the supplier.",
            )}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />
        </label>
        <label>
          API Key
          <span className="secret-input">
            <UiInput
              aria-label="API Key"
              type={showKey ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              value={key}
              disabled={keyLoading}
              placeholder={
                keyLoading
                  ? translate("正在读取已保存的密钥…", "Loading saved key…")
                  : translate("输入你的 API Key", "Management Enter your API Key.")
              }
              onChange={(e) => setKey(e.target.value)}
            />
            <UiButton
              type="button"
              className="icon-button"
              disabled={keyLoading || !key}
              aria-label={
                showKey
                  ? translate("隐藏 API Key", "Hide API key")
                  : translate("显示 API Key", "Show API key")
              }
              aria-pressed={showKey}
              onClick={() => setShowKey((value) => !value)}
            >
              {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
            </UiButton>
          </span>
        </label>
        <p className="form-hint">
          <ShieldCheck size={13} />
          {translate(
            "API Key 保存在本机，仅当前用户可读写。",
            "API Key is saved on this machine and only the current user can read and write.",
          )}
          {endpoints &&
            translate(
              "调用模型时，密钥将发送至上方地址。",
              "Management When calling models, the key will be sent to the above address.",
            )}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          {s.profiles.some((p) => p.id === profile.id) && (
            <UiButton
              type="button"
              className="text-button danger"
              onClick={() =>
                void call("save_model_key", { profileId: profile.id, key: "" })
                  .then(() => {
                    s.update({
                      profiles: s.profiles.filter((p) => p.id !== profile.id),
                    });
                    onClose();
                  })
                  .catch((e) => setError(errorText(e)))
              }
            >
              {translate("删除配置与密钥", "Remove configuration and keys")}
            </UiButton>
          )}
          <UiButton type="button" className="secondary" onClick={onClose}>
            {translate("取消", "Cancel")}
          </UiButton>
          <UiButton loading={busy} className="primary" disabled={busy || keyLoading}>
            <Save size={14} />
            {translate("保存配置", "Save Configuration")}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
