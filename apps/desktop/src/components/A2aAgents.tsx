import { useEffect, useState } from "react";
import * as Context from "@radix-ui/react-context-menu";
import { Button, Checkbox, Empty, Input, confirmAction } from "@lumo/ui";
import { Network, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { A2aConnection } from "@lumo/protocol/native-wire";
import { defaultA2aConnection, sameA2aEndpoint } from "../lib/a2a";
import {
  removeA2aAgent,
  saveA2aAgent,
  type A2aAuthView,
  type A2aHeaderPair,
} from "../lib/a2a-configuration";
import { call, errorText, uid } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { Agent } from "../lib/types";
import { Modal } from "./Modal";
import { Select } from "./Select";
import "./A2aAgents.less";

type HeaderRow = { id: string; name: string; value: string };

export function A2aAgents() {
  const hub = useHub();
  const agents = hub.agents.filter((agent) => agent.protocol === "a2a");
  const [editing, setEditing] = useState<Agent>();

  async function remove(agent: Agent) {
    const confirmed = await confirmAction(`移除「${agent.name}」及其保存的连接凭证？`, {
      title: "移除 A2A Agent",
      confirmText: "移除",
      danger: true,
    });
    if (confirmed) await removeA2aAgent(agent);
  }

  return (
    <>
      <div className="a2a-toolbar">
        {agents.length > 0 && (
          <Button className="secondary" loading={hub.detecting} onClick={() => void hub.detect()}>
            <RefreshCw size={14} /> 检测连接
          </Button>
        )}
        <Button
          className="primary"
          onClick={() =>
            setEditing({
              id: uid(),
              protocol: "a2a",
              command: "",
              args: [],
              env: {},
              name: "",
              description: "",
              color: "var(--accent)",
              a2a: defaultA2aConnection,
            })
          }
        >
          <Plus size={15} /> 添加 A2A Agent
        </Button>
      </div>
      <div className="settings-list">
        {agents.map((agent) => {
          const detection = hub.detections.find((item) => item.id === agent.id);
          const readiness = detection?.readiness || "unknown";
          return (
            <Context.Root key={agent.id}>
              <Context.Trigger asChild>
                <article className="setting-row a2a-row">
                  <span className="a2a-mark">
                    <Network size={18} />
                  </span>
                  <div className="a2a-summary">
                    <div className="agent-name-line">
                      <strong>{agent.name}</strong>
                      <span className={`agent-readiness ${readiness}`}>
                        <span>
                          {readiness === "ready"
                            ? "已连接"
                            : readiness === "unavailable"
                              ? "连接异常"
                              : "待检测"}
                        </span>
                      </span>
                    </div>
                    <p className="a2a-endpoint" title={agent.a2a?.url}>
                      {agent.a2a?.url}
                    </p>
                    {readiness === "unavailable" && (
                      <p className="agent-readiness unavailable">{detection?.detail}</p>
                    )}
                  </div>
                  <Button className="secondary" onClick={() => setEditing(agent)}>
                    配置
                  </Button>
                </article>
              </Context.Trigger>
              <Context.Portal>
                <Context.Content className="menu-content session-menu" collisionPadding={10}>
                  <Context.Item
                    className="menu-item session-menu-item danger"
                    onSelect={() =>
                      void remove(agent).catch((error) => hub.notify(errorText(error)))
                    }
                  >
                    <Trash2 size={15} />
                    <span>移除 A2A Agent</span>
                  </Context.Item>
                </Context.Content>
              </Context.Portal>
            </Context.Root>
          );
        })}
        {!agents.length && <Empty title="尚未连接 A2A Agent" size="compact" />}
      </div>
      {editing && <ConnectionForm agent={editing} onClose={() => setEditing(undefined)} />}
    </>
  );
}

function ConnectionForm({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const [form, setForm] = useState(agent);
  const [card, setCard] = useState("");
  const [token, setToken] = useState<string>();
  const [savedAuth, setSavedAuth] = useState<{ hasToken: boolean; rows: HeaderRow[] }>();
  const [draftHeaders, setDraftHeaders] = useState<HeaderRow[]>([]);
  const [authError, setAuthError] = useState("");
  const [authAttempt, setAuthAttempt] = useState(0);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState({ error: false, text: "" });
  const connection = form.a2a || defaultA2aConnection;
  const clean = {
    ...form,
    name: form.name.trim(),
    a2a: {
      ...connection,
      url: connection.url.trim(),
      tenant: connection.tenant?.trim() || undefined,
    },
  };
  const existing = Boolean(agent.name);
  const savedUrl = existing ? agent.a2a?.url : undefined;
  const usingSavedEndpoint = !!savedUrl && sameA2aEndpoint(savedUrl, clean.a2a.url);
  const headerRows = usingSavedEndpoint ? savedAuth?.rows : draftHeaders;
  const hasSavedToken = usingSavedEndpoint && savedAuth?.hasToken;
  const headers = headerRows
    ?.filter(({ name, value }) => name.trim() || value)
    .map(({ name, value }): A2aHeaderPair => [name.trim(), value]);

  useEffect(() => {
    if (!savedUrl) return;
    let active = true;
    void call<A2aAuthView>("a2a_load_auth", { agent }).then(
      ({ hasToken, headers }) => {
        if (active) {
          setSavedAuth({
            hasToken,
            rows: headers.map(([name, value]) => ({ id: uid(), name, value })),
          });
        }
      },
      (error: unknown) => {
        if (active) setAuthError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [agent, authAttempt, savedUrl]);

  const patch = (next: Partial<Agent>) => {
    setForm((value) => ({ ...value, ...next }));
    setMessage({ error: false, text: "" });
  };
  const change = (next: Partial<A2aConnection>) => patch({ a2a: { ...connection, ...next } });
  const editHeaders = (rows: HeaderRow[]) => {
    if (usingSavedEndpoint && savedAuth) setSavedAuth({ ...savedAuth, rows });
    else setDraftHeaders(rows);
    setMessage({ error: false, text: "" });
  };

  async function perform(action: string, job: () => Promise<void>) {
    setBusy(action);
    setMessage({ error: false, text: "" });
    try {
      await job();
    } catch (error) {
      setMessage({ error: true, text: errorText(error) });
    } finally {
      setBusy("");
    }
  }
  return (
    <Modal
      title={existing ? `配置 ${agent.name}` : "添加 A2A Agent"}
      onClose={() => !busy && onClose()}
    >
      <form
        className="a2a-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !clean.name || !clean.a2a.url || !headers) return;
          void perform("save", async () => {
            await saveA2aAgent(existing ? agent : undefined, clean, {
              token: token?.trim(),
              headers,
            });
            onClose();
          });
        }}
      >
        {!existing && (
          <div className="a2a-card-import">
            <label>
              Agent Card 地址
              <Input
                value={card}
                placeholder="https://agent.example.com/.well-known/agent-card.json"
                onChange={(e) => setCard(e.target.value)}
              />
            </label>
            <Button
              type="button"
              className="secondary"
              loading={busy === "card"}
              disabled={!card.trim() || !!busy}
              onClick={() =>
                void perform("card", async () => {
                  const result = await call<{
                    name: string;
                    description: string;
                    connection: A2aConnection;
                  }>("a2a_discover", { address: card.trim() });
                  patch({
                    name: result.name,
                    description: result.description.trim(),
                    a2a: result.connection,
                  });
                  setMessage({ error: false, text: "已读取 Agent Card" });
                })
              }
            >
              读取配置
            </Button>
          </div>
        )}
        <label>
          名称
          <Input
            required
            maxLength={80}
            value={form.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label>
          服务地址
          <Input
            required
            type="url"
            value={connection.url}
            placeholder="https://agent.example.com/a2a"
            onChange={(e) => change({ url: e.target.value })}
          />
        </label>
        <div className="form-row a2a-columns">
          <label>
            协议版本
            <Select
              label="协议版本"
              value={connection.version}
              options={["1.0", "0.3"].map((value) => ({ value, label: value }))}
              onValueChange={(version) =>
                change({ version, tenant: version === "1.0" ? connection.tenant : undefined })
              }
            />
          </label>
          <label>
            接口类型
            <Select
              label="接口类型"
              value={connection.binding}
              options={[
                { value: "JSONRPC", label: "JSON-RPC" },
                { value: "HTTP+JSON", label: "HTTP+JSON" },
              ]}
              onValueChange={(binding) => change({ binding })}
            />
          </label>
        </div>
        {connection.version === "1.0" && (
          <label>
            租户
            <Input
              value={connection.tenant || ""}
              onChange={(e) => change({ tenant: e.target.value })}
            />
          </label>
        )}
        <label className="a2a-stream">
          <Checkbox
            checked={connection.streaming}
            onChange={(e) => change({ streaming: e.target.checked })}
          />
          流式响应
        </label>
        <label>
          Bearer 令牌
          <Input
            type="password"
            autoComplete="new-password"
            value={token || ""}
            placeholder={hasSavedToken && token === undefined ? "已保存" : undefined}
            onChange={(e) => {
              setToken(e.target.value);
              setMessage({ error: false, text: "" });
            }}
          />
        </label>
        {hasSavedToken && token !== "" && (
          <Button
            type="button"
            className="text-button a2a-token-clear"
            disabled={!!busy}
            onClick={() => {
              setToken("");
              setMessage({ error: false, text: "保存时清除令牌" });
            }}
          >
            清除令牌
          </Button>
        )}
        <details
          className="a2a-headers"
          onInvalidCapture={(event) => {
            event.currentTarget.open = true;
          }}
        >
          <summary>自定义请求头</summary>
          <div className="a2a-header-fields">
            <Button
              type="button"
              className="secondary"
              disabled={!!busy || !headerRows}
              onClick={() =>
                headerRows && editHeaders([...headerRows, { id: uid(), name: "", value: "" }])
              }
            >
              <Plus size={14} /> 添加请求头
            </Button>
            {headerRows?.map(({ id, name, value }, index) => (
              <div className="a2a-header-row" key={id}>
                <Input
                  aria-label={`请求头名称 ${index + 1}`}
                  placeholder="名称"
                  autoCapitalize="off"
                  spellCheck={false}
                  required={!!value}
                  disabled={!!busy}
                  value={name}
                  onChange={(e) =>
                    editHeaders(
                      headerRows.map((row) =>
                        row.id === id ? { ...row, name: e.target.value } : row,
                      ),
                    )
                  }
                />
                <Input
                  aria-label={`请求头值 ${index + 1}`}
                  placeholder="值"
                  type="password"
                  autoComplete="new-password"
                  disabled={!!busy}
                  value={value}
                  onChange={(e) =>
                    editHeaders(
                      headerRows.map((row) =>
                        row.id === id ? { ...row, value: e.target.value } : row,
                      ),
                    )
                  }
                />
                <Button
                  type="button"
                  className="icon-button"
                  disabled={!!busy}
                  aria-label={`移除请求头 ${index + 1}`}
                  onClick={() => editHeaders(headerRows.filter((row) => row.id !== id))}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
          </div>
        </details>
        {usingSavedEndpoint && !headerRows && authError && (
          <div className="a2a-auth-error">
            <p className="form-error" role="alert">
              {authError}
            </p>
            <Button
              type="button"
              className="secondary"
              onClick={() => {
                setAuthError("");
                setAuthAttempt((attempt) => attempt + 1);
              }}
            >
              重试
            </Button>
          </div>
        )}
        {message.text && (
          <p
            className={message.error ? "form-error" : "form-hint"}
            role={message.error ? "alert" : "status"}
          >
            {message.text}
          </p>
        )}
        <div className="modal-actions">
          <Button
            type="button"
            className="secondary"
            loading={busy === "test"}
            disabled={!clean.a2a.url || !headers || !!busy}
            onClick={() =>
              void perform("test", async () => {
                await call("a2a_test", { agent: clean, tokenOverride: token?.trim(), headers });
                setMessage({ error: false, text: "连接成功" });
              })
            }
          >
            测试连接
          </Button>
          <Button
            className="primary"
            type="submit"
            loading={busy === "save"}
            disabled={!clean.name || !clean.a2a.url || !headers || !!busy}
          >
            保存
          </Button>
        </div>
      </form>
    </Modal>
  );
}
