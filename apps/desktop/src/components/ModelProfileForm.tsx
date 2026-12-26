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
          if (alive) setError("已配置密钥，但读取失败，请重新打开或输入新密钥");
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
      title={s.profiles.some((item) => item.id === profile.id) ? "编辑模型配置" : "添加模型配置"}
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
              if (!["https:", "http:"].includes(url.protocol)) throw Error("地址必须使用 HTTP(S)");
              if (!profile.hasKey && !key) throw Error("请填写 API Key");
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
          配置名称
          <UiInput
            required
            value={form.name}
            placeholder="例如：我的 OpenAI / 公司网关"
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        {endpoints ? (
          <label>
            供应商接口
            <Select
              label="供应商接口"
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
            <summary>高级设置</summary>
            <label>
              供应商接口
              <SelectField
                value={form.protocol}
                onChange={(e) =>
                  setForm({
                    ...form,
                    protocol: e.target.value as Profile["protocol"],
                  })
                }
              >
                <option value="auto">自动识别（推荐）</option>
                <option value="responses">OpenAI Responses</option>
                <option value="anthropic">Anthropic Messages</option>
                <option value="openai">OpenAI Chat Completions</option>
              </SelectField>
            </label>
            <p className="form-hint">自动识别失败时再手动选择。</p>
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
          模型 ID
          <UiInput
            required
            value={form.model}
            placeholder="填写供应商实际支持的模型 ID"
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
              placeholder={keyLoading ? "正在读取已保存的密钥…" : "输入你的 API Key"}
              onChange={(e) => setKey(e.target.value)}
            />
            <UiButton
              type="button"
              className="icon-button"
              disabled={keyLoading || !key}
              aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
              aria-pressed={showKey}
              onClick={() => setShowKey((value) => !value)}
            >
              {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
            </UiButton>
          </span>
        </label>
        <p className="form-hint">
          <ShieldCheck size={13} />
          API Key 保存在本机，仅当前用户可读写。
          {endpoints && "调用模型时，密钥将发送至上方地址。"}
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
              删除配置与密钥
            </UiButton>
          )}
          <UiButton type="button" className="secondary" onClick={onClose}>
            取消
          </UiButton>
          <UiButton loading={busy} className="primary" disabled={busy || keyLoading}>
            <Save size={14} />
            保存配置
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
