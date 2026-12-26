import { t as translate } from "../lib/i18n";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useState } from "react";
import { ModalForm } from "./Modal";
import { Plus, Trash2 } from "lucide-react";
import { JsonEditor } from "./JsonEditor";
import { Select } from "./Select";
import { parseMcpDocument, type McpConfig, type McpDocument } from "../lib/mcp-config";

type Pair = [string, string];
function PairFields({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Pair[];
  onChange: (v: Pair[]) => void;
}) {
  return (
    <div className="mcp-field-section">
      <label>{label}</label>
      {value.map(([key, val], index) => (
        <div className="mcp-pair" key={index}>
          <UiInput
            aria-label={translate("{0}键 {1}", "{0} key {1}", label, index + 1)}
            placeholder={translate("键", "Keys")}
            required={!!val}
            value={key}
            onChange={(e) =>
              onChange(value.map((p, i) => (i === index ? [e.target.value, p[1]] : p)))
            }
          />
          <UiInput
            aria-label={translate("{0}值 {1}", "{0} value {1}", label, index + 1)}
            placeholder={translate("值", "Value")}
            value={val}
            onChange={(e) =>
              onChange(value.map((p, i) => (i === index ? [p[0], e.target.value] : p)))
            }
          />
          <UiButton
            type="button"
            className="icon-button"
            aria-label={translate("移除{0} {1}", "Remove {0} {1}", label, index + 1)}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
          >
            <Trash2 size={14} />
          </UiButton>
        </div>
      ))}
      <UiButton
        type="button"
        className="mcp-add-row"
        onClick={() => onChange([...value, ["", ""]])}
      >
        <Plus size={14} />
        {translate("添加", "Composer Controls ")}
        {label}
      </UiButton>
    </div>
  );
}

function ServerFields({
  name,
  config,
  onName,
  onChange,
  onValidity,
}: {
  name: string;
  config: McpConfig;
  onName: (n: string) => void;
  onChange: (c: McpConfig) => void;
  onValidity: (v: boolean) => void;
}) {
  const [env, setEnv] = useState<Pair[]>(
    Object.entries((config.env || {}) as Record<string, string>),
  );
  const [headers, setHeaders] = useState<Pair[]>(
    Object.entries((config.headers || config.http_headers || {}) as Record<string, string>),
  );
  const [args, setArgs] = useState<string[]>((config.args || []) as string[]);
  const kind = String(config.type || (config.url ? "http" : "stdio"));
  const patch = (v: McpConfig) => onChange({ ...config, ...v });
  const pairs = (values: Pair[]) => {
    const keys = values.map(([key]) => key.trim()).filter(Boolean);
    if (new Set(keys).size !== keys.length) return null;
    return Object.fromEntries(
      values.filter(([key]) => key.trim()).map(([key, val]) => [key.trim(), val]),
    );
  };
  const [pairError, setPairError] = useState("");
  const updatePairs = (values: Pair[], field: "env" | "headers") => {
    const result = pairs(values);
    onValidity(!!result);
    setPairError(result ? "" : translate("键名不能重复", "Key cannot be duplicated"));
    if (result)
      patch({
        [field]: result,
        ...(field === "headers" ? { http_headers: undefined } : {}),
      });
  };
  return (
    <>
      <section className="mcp-form-card">
        <label>
          {translate("名称", "Name")}
          <UiInput
            required
            autoFocus
            aria-label={translate("MCP 服务名称", "MCP service name")}
            placeholder={translate("例如：project-tools", "McpForm For example: project-tools")}
            value={name}
            onChange={(e) => onName(e.target.value)}
          />
        </label>
        <div className="mcp-type-row">
          <span>{translate("类型", "Type")}</span>
          <div
            className="segmented"
            role="group"
            aria-label={translate("MCP 连接类型", "MCP connection type")}
          >
            {[
              { id: "stdio", name: "STDIO" },
              { id: "http", name: translate("流式 HTTP", "Streamable HTTP") },
              ...(kind === "sse" ? [{ id: "sse", name: "SSE" }] : []),
            ].map((t) => (
              <UiButton
                type="button"
                key={t.id}
                aria-pressed={kind === t.id}
                className={kind === t.id ? "selected" : ""}
                onClick={() =>
                  patch({
                    type: t.id,
                    ...(t.id === "stdio"
                      ? { url: undefined }
                      : {
                          command: undefined,
                          args: undefined,
                          env: undefined,
                        }),
                  })
                }
              >
                {t.name}
              </UiButton>
            ))}
          </div>
        </div>
      </section>
      <section className="mcp-form-card">
        {kind === "stdio" ? (
          <>
            <label>
              {translate("启动命令", "Start Command")}
              <UiInput
                required
                aria-label={translate("MCP 启动命令", "MCP start command")}
                placeholder={translate(
                  "例如：npx 或可执行文件路径",
                  "McpForm For example: npx or executable path",
                )}
                value={String(config.command || "")}
                onChange={(e) => patch({ command: e.target.value })}
              />
            </label>
            <div className="mcp-field-section">
              <label>{translate("参数", "McpForm parameters")}</label>
              {args.map((arg, index) => (
                <div className="mcp-pair argument" key={index}>
                  <UiInput
                    aria-label={translate("启动参数 {0}", "Start parameter {0}", index + 1)}
                    placeholder={translate("一个参数", "One parameter")}
                    value={arg}
                    onChange={(e) => {
                      const next = args.map((a, i) => (i === index ? e.target.value : a));
                      setArgs(next);
                      patch({ args: next });
                    }}
                  />
                  <UiButton
                    type="button"
                    className="icon-button"
                    aria-label={translate("移除参数 {0}", "Remove parameter {0}", index + 1)}
                    onClick={() => {
                      const next = args.filter((_, i) => i !== index);
                      setArgs(next);
                      patch({ args: next });
                    }}
                  >
                    <Trash2 size={14} />
                  </UiButton>
                </div>
              ))}
              <UiButton
                type="button"
                className="mcp-add-row"
                onClick={() => {
                  setArgs([...args, ""]);
                  patch({ args: [...args, ""] });
                }}
              >
                <Plus size={14} />
                {translate("添加参数", "Add Parameter")}
              </UiButton>
            </div>
            <PairFields
              label={translate("环境变量", "Environment variables")}
              value={env}
              onChange={(v) => {
                setEnv(v);
                updatePairs(v, "env");
              }}
            />
          </>
        ) : (
          <>
            <label>
              {translate("服务地址", "Service Address")}
              <UiInput
                required
                aria-label={translate("MCP 服务地址", "MCP service address")}
                placeholder="https://example.com/mcp"
                value={String(config.url || "")}
                onChange={(e) => patch({ url: e.target.value })}
              />
            </label>
            <PairFields
              label={translate("请求头", "Request")}
              value={headers}
              onChange={(v) => {
                setHeaders(v);
                updatePairs(v, "headers");
              }}
            />
            <p className="form-hint">
              {translate(
                "需要登录的服务会自动发现 OAuth 授权。",
                "The service that requires a login will automatically find OAuth authorization.",
              )}
            </p>
            <details className="mcp-oauth">
              <summary>
                {translate("OAuth 客户端配置（可选）", "McpForm Optional OAuth client configuration")}
              </summary>
              {(
                [
                  ["clientId", "Client ID"],
                  ["clientSecret", "Client Secret"],
                  ["scopes", "Scopes"],
                ] as const
              ).map(([key, title]) => {
                const oauth = (config.oauth || {}) as Record<string, unknown>;
                return (
                  <label key={key}>
                    {title}
                    <UiInput
                      type={key === "clientSecret" ? "password" : "text"}
                      autoComplete="off"
                      value={
                        Array.isArray(oauth[key])
                          ? (oauth[key] as string[]).join(" ")
                          : String(oauth[key] || "")
                      }
                      onChange={(e) =>
                        patch({
                          oauth: {
                            ...oauth,
                            [key]:
                              key === "scopes"
                                ? e.target.value.split(/\s+/).filter(Boolean)
                                : e.target.value,
                          },
                        })
                      }
                    />
                  </label>
                );
              })}
            </details>
          </>
        )}
        {pairError && <MessageFeedback>{pairError}</MessageFeedback>}
      </section>
    </>
  );
}

export function McpForm({
  content,
  onSave,
  onCancel,
  children,
}: {
  content?: string;
  onSave: (name: string, content: string) => Promise<void>;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const [source, setSource] = useState(() => {
    try {
      return JSON.stringify(
        parseMcpDocument(content || '{"mcpServers":{"":{"type":"stdio","command":"","args":[]}}}'),
        null,
        2,
      );
    } catch {
      return content || '{"mcpServers":{"":{"type":"stdio","command":"","args":[]}}}';
    }
  });
  const [document, setDocument] = useState<McpDocument>(() => {
    try {
      return parseMcpDocument(source);
    } catch {
      return { mcpServers: { "": { type: "stdio", command: "", args: [] } } };
    }
  });
  const [jsonMode, setJsonMode] = useState(
    !!content &&
      (() => {
        try {
          parseMcpDocument(content);
          return false;
        } catch {
          return !content.includes('"mcpServers": {}');
        }
      })(),
  );
  const [selected, setSelected] = useState(0);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [validPairs, setValidPairs] = useState(true);
  const entries = Object.entries(document.mcpServers);
  const current = entries[selected] || entries[0];
  const update = (name: string, config: McpConfig) => {
    if (entries.some(([other], i) => i !== selected && other === name)) {
      setError(translate("MCP 服务名称不能重复", "McpForm MCP service name cannot be repeated"));
      return;
    }
    setError("");
    setDocument((d) => ({
      ...d,
      mcpServers: Object.fromEntries(
        entries.map((entry, i) => (i === selected ? [name, config] : entry)),
      ),
    }));
  };
  return (
    <ModalForm
      className="mcp-config-form"
      onSubmit={(event) => {
        event.preventDefault();
        try {
          const data = parseMcpDocument(jsonMode ? source : JSON.stringify(document));
          setError("");
          setBusy(true);
          void onSave(Object.keys(data.mcpServers)[0], JSON.stringify(data, null, 2))
            .catch((e) => setError(String(e)))
            .finally(() => setBusy(false));
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      {children}
      {jsonMode ? (
        <JsonEditor
          value={source}
          onChange={setSource}
          label={translate("MCP JSON 配置", "MCP JSON configuration")}
        />
      ) : (
        <>
          {entries.length > 1 && (
            <Select
              label={translate("选择 MCP 服务", "Select MCP service")}
              value={String(selected)}
              onValueChange={(v) => {
                setSelected(Number(v));
                setVersion((n) => n + 1);
              }}
              options={entries.map(([name], i) => ({
                value: String(i),
                label: name,
              }))}
            />
          )}
          <ServerFields
            key={`${selected}-${version}`}
            name={current[0]}
            config={current[1]}
            onName={(n) => update(n, current[1])}
            onChange={(c) => update(current[0], c)}
            onValidity={setValidPairs}
          />
        </>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="modal-actions mcp-actions">
        <UiButton
          type="button"
          className="text-button"
          onClick={() => {
            if (jsonMode) {
              try {
                setDocument(parseMcpDocument(source));
                setSelected(0);
                setVersion((n) => n + 1);
                setJsonMode(false);
                setError("");
              } catch (e) {
                setError((e as Error).message);
              }
            } else {
              setSource(JSON.stringify(document, null, 2));
              setJsonMode(true);
            }
          }}
        >
          {jsonMode
            ? translate("返回表单", "Returns Form")
            : translate("高级 · JSON", "Advanced · JSON")}
        </UiButton>
        <span />
        <UiButton type="button" className="secondary" onClick={onCancel}>
          {translate("取消", "Cancel")}
        </UiButton>
        <UiButton
          type="submit"
          className="primary"
          loading={busy}
          disabled={!jsonMode && !validPairs}
        >
          {busy ? translate("保存中…", "Saving...") : translate("保存", "Save")}
        </UiButton>
      </div>
    </ModalForm>
  );
}
