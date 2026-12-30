import { t as translate, useLocale } from "../lib/i18n";
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { Eye, EyeOff, Plus, Save, ShieldCheck, Trash2 } from "lucide-react";
import { useHub } from "../lib/store";
import { call, errorText, uid } from "../lib/bridge";
import type { Profile } from "../lib/types";
import { Modal } from "./Modal";
import { Select, SelectField } from "./Select";
import { modelInterfaces, modelProtocols, type ModelEndpoints } from "./ModelRecommendations";

// Match the request headers reserved by the native gateway.
const reservedHeaders = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "host",
  "http2-settings",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const headerNamePattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const credentialHeader =
  /(?:^|[-_])(?:auth|authorization|cookie|credentials?|api[-_]?key|key|password|secret|token)(?:$|[-_])/i;
// eslint-disable-next-line no-control-regex -- Reject HTTP control characters other than HTAB.
const invalidHeaderValue = /[\x00-\x08\x0a-\x1f\x7f]/;

type HeaderRow = { id: string; name: string; value: string };
type HeaderError = { id: string; field: "name" | "value"; message: string };

function headerRows(headers?: Record<string, string>): HeaderRow[] {
  return Object.entries(headers ?? {}).map(([name, value]) => ({ id: uid(), name, value }));
}

function validateHeaders(rows: HeaderRow[]): { headers: Record<string, string> } | HeaderError {
  const names = new Set<string>();
  const entries = [];
  for (const { id, name: rawName, value } of rows) {
    const name = rawName.trim();
    if (!name && !value) continue;
    if (!headerNamePattern.test(name))
      return {
        id,
        field: "name",
        message: translate("请输入有效的请求头名称。", "Enter a valid header name."),
      };
    const normalized = name.toLowerCase();
    if (reservedHeaders.has(normalized))
      return {
        id,
        field: "name",
        message: translate(
          "该请求头由模型网关管理。",
          "This header is managed by the model gateway.",
        ),
      };
    if (names.has(normalized))
      return {
        id,
        field: "name",
        message: translate("请求头名称不能重复。", "Header names must be unique."),
      };
    if (invalidHeaderValue.test(value))
      return {
        id,
        field: "value",
        message: translate(
          "请求头值包含无效字符。",
          "The header value contains invalid characters.",
        ),
      };
    names.add(normalized);
    entries.push([name, value]);
  }
  return { headers: Object.fromEntries(entries) };
}

function SecretInput({
  revealLabel,
  hideLabel,
  mask = true,
  ...props
}: ComponentProps<typeof UiInput> & { revealLabel: string; hideLabel: string; mask?: boolean }) {
  const [visible, setVisible] = useState(false);
  if (!mask) return <UiInput {...props} type="text" autoComplete="off" spellCheck={false} />;
  return (
    <span className="lumo-composite-field secret-input">
      <UiInput
        {...props}
        type={visible ? "text" : "password"}
        className="lumo-composite-input"
        autoComplete="off"
        spellCheck={false}
      />
      <UiButton
        type="button"
        className="icon-button"
        disabled={props.disabled || !props.value}
        aria-label={visible ? hideLabel : revealLabel}
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      </UiButton>
    </span>
  );
}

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
  useLocale();
  const s = useHub();
  const formId = useId();
  const advanced = useRef<HTMLDetailsElement>(null);
  const [editing] = useState(() => s.profiles.some((item) => item.id === profile.id));
  const [form, setForm] = useState(profile);
  const [rows, setRows] = useState<HeaderRow[]>([]);
  const [headersStatus, setHeadersStatus] = useState(editing ? "loading" : "ready");
  const [headerError, setHeaderError] = useState<HeaderError | null>(null);
  const [key, setKey] = useState("");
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
  useEffect(() => {
    if (!editing) return;
    let alive = true;
    void call<Record<string, string>>("load_model_headers", { profileId: profile.id })
      .then((headers) => {
        if (!alive) return;
        setRows(headerRows(headers));
        setHeadersStatus("ready");
      })
      .catch(() => {
        if (alive) setHeadersStatus("failed");
      });
    return () => {
      alive = false;
    };
  }, [editing, profile.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function changeHeader(id: string, field: HeaderError["field"], value: string) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
    if (headerError?.id === id) setHeaderError(null);
  }

  return (
    <Modal
      title={
        editing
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
          if (busy || keyLoading || headersStatus === "loading") return;
          const validated = validateHeaders(rows);
          if ("message" in validated) {
            setHeaderError(validated);
            if (advanced.current) advanced.current.open = true;
            document.getElementById(`${formId}-${validated.id}-${validated.field}`)?.focus();
            return;
          }
          setHeaderError(null);
          void (async () => {
            setBusy(true);
            setError("");
            try {
              const url = new URL(form.baseUrl);
              if (!["https:", "http:"].includes(url.protocol))
                throw Error(translate("地址必须使用 HTTP(S)", "Address must use HTTP(S)"));
              if (!profile.hasKey && !key)
                throw Error(translate("请填写 API Key", "Please fill in API Key"));
              await call("save_model_key", {
                profileId: form.id,
                key: key || undefined,
                headers: headersStatus === "ready" ? validated.headers : undefined,
              });
              const { headers: _headers, ...settings } = form;
              s.update({
                profiles: [
                  ...s.profiles.filter((p) => p.id !== form.id),
                  { ...settings, hasKey: !!key || profile.hasKey },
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
          {translate("配置名称", "Configuration name")}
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
            {translate("供应商接口", "Supplier interface")}
            <Select
              label={translate("供应商接口", "Supplier interface")}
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
        ) : null}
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
              "Filling in models supported by the supplier",
            )}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />
        </label>
        <div className="model-key-field">
          <label htmlFor={`${formId}-key`}>API Key</label>
          <SecretInput
            id={`${formId}-key`}
            revealLabel={translate("显示 API Key", "Show API key")}
            hideLabel={translate("隐藏 API Key", "Hide API key")}
            value={key}
            disabled={keyLoading}
            placeholder={
              keyLoading
                ? translate("正在读取已保存的密钥…", "Loading saved key…")
                : translate("输入你的 API Key", "Enter your API Key")
            }
            onChange={(e) => setKey(e.target.value)}
          />
        </div>
        <p className="form-hint">
          <ShieldCheck size={13} />
          {translate(
            "API Key 保存在本机，仅当前用户可读写。",
            "API Key is saved locally and is readable and writable only by the current user.",
          )}
          {endpoints &&
            translate(
              "调用模型时，密钥将发送至上方地址。",
              "When calling the model, the key is sent to the address above.",
            )}
        </p>
        <details className="model-advanced" ref={advanced}>
          <summary>{translate("高级设置", "Advanced settings")}</summary>
          {!endpoints && (
            <>
              <label className="model-protocol-field">
                {translate("供应商接口", "Supplier interface")}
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
                    {translate("自动识别（推荐）", "Automatically identify (recommended)")}
                  </option>
                  <option value="responses">OpenAI Responses</option>
                  <option value="anthropic">Anthropic Messages</option>
                  <option value="openai">OpenAI Chat Completions</option>
                </SelectField>
              </label>
              <p className="form-hint">
                {translate(
                  "自动识别失败时再手动选择。",
                  "Manually select if automatic identification fails.",
                )}
              </p>
            </>
          )}
          <fieldset className="model-headers" disabled={headersStatus !== "ready"}>
            <legend>{translate("自定义请求头", "Custom request headers")}</legend>
            {headersStatus === "loading" && (
              <p className="form-hint" role="status">
                {translate("正在读取请求头…", "Loading request headers…")}
              </p>
            )}
            {headersStatus === "failed" && (
              <p className="model-header-error" role="alert">
                {translate(
                  "无法读取请求头，请重新打开配置后编辑。",
                  "Could not read request headers. Reopen this configuration to edit them.",
                )}
              </p>
            )}
            {rows.map(({ id, name, value }) => {
              const rowId = `${formId}-${id}`;
              const error = headerError?.id === id ? headerError : null;
              return (
                <div className="model-header-row" key={id}>
                  <div className="model-header-field">
                    <label htmlFor={`${rowId}-name`}>{translate("名称", "Name")}</label>
                    <UiInput
                      id={`${rowId}-name`}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="X-Workspace"
                      value={name}
                      aria-invalid={error?.field === "name" || undefined}
                      aria-describedby={error?.field === "name" ? `${rowId}-error` : undefined}
                      onChange={(e) => changeHeader(id, "name", e.target.value)}
                    />
                  </div>
                  <div className="model-header-field">
                    <label htmlFor={`${rowId}-value`}>{translate("值", "Value")}</label>
                    <SecretInput
                      id={`${rowId}-value`}
                      mask={credentialHeader.test(name.trim())}
                      revealLabel={translate("显示请求头值", "Show header value")}
                      hideLabel={translate("隐藏请求头值", "Hide header value")}
                      value={value}
                      aria-invalid={error?.field === "value" || undefined}
                      aria-describedby={error?.field === "value" ? `${rowId}-error` : undefined}
                      onChange={(e) => changeHeader(id, "value", e.target.value)}
                      onPaste={(e) => {
                        if (invalidHeaderValue.test(e.clipboardData.getData("text"))) {
                          e.preventDefault();
                          setHeaderError({
                            id,
                            field: "value",
                            message: translate(
                              "请求头值包含无效字符。",
                              "The header value contains invalid characters.",
                            ),
                          });
                        }
                      }}
                    />
                  </div>
                  <UiButton
                    type="button"
                    className="icon-button"
                    aria-label={translate("删除请求头", "Remove header")}
                    onClick={() => {
                      setRows((current) => current.filter((row) => row.id !== id));
                      if (error) setHeaderError(null);
                    }}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </UiButton>
                  {error && (
                    <p className="model-header-error" id={`${rowId}-error`} role="alert">
                      {error.message}
                    </p>
                  )}
                </div>
              );
            })}
            <UiButton
              type="button"
              className="secondary"
              onClick={() => {
                const row = { id: uid(), name: "", value: "" };
                setRows((current) => [...current, row]);
              }}
            >
              <Plus size={14} aria-hidden="true" />
              {translate("添加请求头", "Add header")}
            </UiButton>
          </fieldset>
        </details>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          {editing && (
            <UiButton
              type="button"
              className="text-button danger"
              onClick={() =>
                void call("save_model_key", { profileId: profile.id, key: "" })
                  .then(async () => {
                    s.update({
                      profiles: s.profiles.filter((p) => p.id !== profile.id),
                    });
                    await s.save();
                    onClose();
                  })
                  .catch((e) => setError(errorText(e)))
              }
            >
              {translate("删除配置与密钥", "Delete configuration and keys")}
            </UiButton>
          )}
          <UiButton type="button" className="secondary" onClick={onClose}>
            {translate("取消", "Cancel")}
          </UiButton>
          <UiButton
            loading={busy}
            className="primary"
            disabled={busy || keyLoading || headersStatus === "loading"}
          >
            <Save size={14} />
            {translate("保存配置", "Save configuration")}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
