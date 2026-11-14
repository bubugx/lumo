// Developer-only protocol acceptance fixture; never imported by the product UI.
import { useEffect, useRef, useState } from "react";
import { Copy, Loader2, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import {
  controlMcp,
  scopeLabel,
  auditLabel,
  type ControlStatus,
  type ControlConsent,
  type ControlClient,
} from "../../apps/desktop/src/lib/control-mcp";
import { errorText } from "../../apps/desktop/src/lib/bridge";
import { useHub } from "../../apps/desktop/src/lib/store";
import { Modal } from "../../apps/desktop/src/components/Modal";
import { ManagementSearch, matchesSearch } from "../../apps/desktop/src/components/ManagementSearch";
import "./control-mcp-lab.css";

export function ControlMcpSettings() {
  const page = useHub((s) => s.page);
  const [state, setState] = useState<ControlStatus>();
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [initial, setInitial] = useState(true);
  const [query, setQuery] = useState("");
  const [port, setPort] = useState("38073");
  const [publicOrigin, setPublicOrigin] = useState("");
  const [verified, setVerified] = useState(false);
  const [register, setRegister] = useState(false);
  const [editing, setEditing] = useState<ControlClient>();
  const [consent, setConsent] = useState<ControlConsent>();
  const [revoke, setRevoke] = useState<{
    id: string;
    name: string;
    client: boolean;
  }>();
  const [copied, setCopied] = useState(false);
  const alive = useRef(true),
    loading = useRef(false),
    acting = useRef(false);
  async function refresh() {
    if (loading.current) return;
    loading.current = true;
    try {
      const next = await controlMcp.status();
      if (alive.current) {
        setState((previous) => ({
          ...next,
          projects: next.projects || previous?.projects,
        }));
        setLoadError("");
      }
    } catch (e) {
      if (alive.current) setLoadError(errorText(e));
    } finally {
      loading.current = false;
      if (alive.current) setInitial(false);
    }
  }
  async function action(run: () => Promise<unknown>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setError("");
    try {
      await run();
      if (alive.current) await refresh();
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      acting.current = false;
      if (alive.current) setBusy(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden && !acting.current) void refresh();
    }, 3000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    setRegister(false);
    setEditing(undefined);
    setConsent(undefined);
    setRevoke(undefined);
  }, [page]);
  useEffect(() => {
    setVerified(false);
    setCopied(false);
  }, [state?.resource]);
  const pending = state?.pending.filter((p) => p.expiresAt > Date.now()) || [];
  const selected = consent && pending.find((p) => p.id === consent.id);
  const clients =
    state?.clients.filter((c) => matchesSearch(query, c.name, c.id)) || [];
  const grants =
    state?.grants.filter((g) =>
      matchesSearch(query, g.clientName, ...g.projects.map((p) => p.name)),
    ) || [];
  return (
    <section className="control-mcp-settings">
      <header className="settings-heading">
        <div>
          <h2>外部访问</h2>
          <p>本机任务接口 · 逐项批准项目与权限</p>
        </div>
        <button
          className="icon-button"
          aria-label="刷新外部访问"
          disabled={busy || initial}
          onClick={() => void refresh()}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      {(error || loadError) &&
        !register &&
        !editing &&
        !selected &&
        !revoke && (
          <p role="alert" className="control-error">
            {error || loadError}
          </p>
        )}
      {initial ? (
        <div className="control-empty" role="status">
          <Loader2 size={20} className="spin" />
          <span>正在读取授权状态</span>
        </div>
      ) : (
        <>
          <section className="setting-section">
            <div className="setting-row">
              <div>
                <strong>MCP 任务接口</strong>
                <p className="form-hint">
                  默认供本机连接，也可配置可信 HTTPS
                  代理供远程使用。关闭应用后停止监听，下次需手动开启。
                </p>
              </div>
              <button
                className={state?.resource ? "secondary" : "primary"}
                disabled={busy || !state}
                onClick={() =>
                  void action(() => {
                    const parsed = Number(port);
                    if (
                      !Number.isInteger(parsed) ||
                      parsed < 1024 ||
                      parsed > 65535
                    )
                      return Promise.reject(
                        new Error("请选择 1024–65535 之间的端口"),
                      );
                    setVerified(false);
                    setCopied(false);
                    return controlMcp.toggle(
                      !state?.resource,
                      parsed,
                      publicOrigin.trim(),
                    );
                  })
                }
              >
                {busy && <Loader2 size={14} className="spin" />}
                {state?.resource ? "关闭接口" : "开启接口"}
              </button>
            </div>
            {!state?.resource && (
              <>
                <label className="control-port">
                  本机端口
                  <input
                    aria-label="本机接口端口"
                    type="number"
                    min={1024}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                  />
                </label>
                <label className="control-public-origin">
                  HTTPS 入口（可选）
                  <input
                    aria-label="外部 HTTPS 入口"
                    type="url"
                    placeholder="https://agent.example.com"
                    value={publicOrigin}
                    onChange={(e) => setPublicOrigin(e.target.value)}
                  />
                </label>
                <p className="form-hint">
                  留空仅限本机。远程入口需自行配置可信证书与代理，使用独立站点地址。
                </p>
              </>
            )}
            {state?.resource && (
              <div className="control-address">
                <code>{state.resource}</code>
                <button
                  className="icon-button"
                  aria-label="复制接口地址"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(state.resource!)
                      .then(() => setCopied(true))
                      .catch((e) => setError(errorText(e)))
                  }
                >
                  <Copy size={14} />
                </button>
                {copied && <span role="status">已复制</span>}
              </div>
            )}
            {state?.publicOrigin && (
              <div className="control-proxy-status">
                <p className="form-hint">
                  本机监听 {state.localAddress}；代理需保留入口的主机名。
                </p>
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      setVerified(false);
                      await controlMcp.verify();
                      if (alive.current) setVerified(true);
                    })
                  }
                >
                  {busy ? (
                    <Loader2 size={14} className="spin" />
                  ) : (
                    <ShieldCheck size={14} />
                  )}
                  检查 HTTPS 入口
                </button>
                {verified && (
                  <p role="status" className="form-hint">
                    证书与入口检查通过，已连接当前 Lumo。
                  </p>
                )}
              </div>
            )}
            <p className="form-hint">
              可按授权查询项目、会话、文件及任务状态，创建空会话或派发普通任务；执行保持本机审批。云端
              Agent 需使用检查通过的 HTTPS 入口。
            </p>
          </section>
          <section className="setting-section">
            <h3>
              待批准访问{" "}
              {pending.length > 0 && (
                <span className="badge">{pending.length}</span>
              )}
            </h3>
            {pending.length ? (
              pending.map((p) => (
                <article className="setting-row" key={p.id}>
                  <div>
                    <strong>{p.clientName}</strong>
                    <p className="form-hint">
                      {p.scopes.map(scopeLabel).join(" · ")}
                    </p>
                    <small>
                      申请于 {new Date(p.createdAt).toLocaleTimeString()}
                    </small>
                  </div>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        const next = await controlMcp.status(true);
                        if (alive.current) {
                          setState(next);
                          setConsent(p);
                        }
                      })
                    }
                  >
                    检查权限
                  </button>
                </article>
              ))
            ) : (
              <p className="control-empty">没有待批准的申请</p>
            )}
          </section>
          <ManagementSearch
            value={query}
            onChange={setQuery}
            label="搜索客户端、授权或项目"
          />
          <section className="setting-section">
            <div className="control-section-heading">
              <h3>已登记客户端</h3>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => setRegister(true)}
              >
                <Plus size={14} />
                登记客户端
              </button>
            </div>
            {clients.map((c) => (
              <article className="setting-row" key={c.id}>
                <div>
                  <strong>{c.name}</strong>
                  <code className="control-id">{c.id}</code>
                  <small>
                    {c.disabled ? "已停用" : "已登记；每次授权仍需本机批准"}
                  </small>
                </div>
                {!c.disabled && (
                  <div className="control-row-actions">
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => setEditing(c)}
                    >
                      修改回调
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        setRevoke({ id: c.id, name: c.name, client: true })
                      }
                    >
                      停用
                    </button>
                  </div>
                )}
              </article>
            ))}
            {!clients.length && (
              <p className="control-empty">
                {query
                  ? "没有匹配的客户端"
                  : "先登记客户端名称和精确回调地址，再配置外部客户端"}
              </p>
            )}
          </section>
          <section className="setting-section">
            <h3>项目授权</h3>
            {grants.map((g) => {
              const inactive = !!g.revokedAt || g.expiresAt <= Date.now();
              return (
                <article className="setting-row" key={g.id}>
                  <div>
                    <strong>
                      {g.clientName}
                      <span className="control-grant-state">
                        {g.revokedAt ? "已撤销" : inactive ? "已过期" : "有效"}
                      </span>
                    </strong>
                    <p>{g.projects.map((p) => p.name).join("、")}</p>
                    <p className="form-hint">
                      {g.scopes.map(scopeLabel).join(" · ")}
                    </p>
                    <small>到期 {new Date(g.expiresAt).toLocaleString()}</small>
                  </div>
                  {!inactive && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        setRevoke({
                          id: g.id,
                          name: g.clientName,
                          client: false,
                        })
                      }
                    >
                      撤销
                    </button>
                  )}
                </article>
              );
            })}
            {!grants.length && (
              <p className="control-empty">
                没有{query ? "匹配的" : "已批准的"}项目授权
              </p>
            )}
          </section>
          <details className="setting-section">
            <summary>最近授权记录</summary>
            <div className="control-audit">
              {state?.audit.map((a) => (
                <div key={a.id}>
                  <span>{auditLabel(a.action)}</span>
                  <time>{new Date(a.at).toLocaleString()}</time>
                </div>
              ))}
              {!state?.audit.length && (
                <p className="control-empty">暂无记录</p>
              )}
            </div>
          </details>
        </>
      )}
      {(register || editing) && (
        <RegisterClient
          key={editing?.id || "new"}
          client={editing}
          error={error || loadError}
          busy={busy}
          onClose={() => {
            setRegister(false);
            setEditing(undefined);
          }}
          onSubmit={(name, uris) =>
            void action(async () => {
              if (editing) await controlMcp.updateClient(editing.id, uris);
              else await controlMcp.register(name, uris);
              setRegister(false);
              setEditing(undefined);
            })
          }
        />
      )}
      {selected && state && (
        <ConsentDialog
          error={error || loadError}
          key={selected.id}
          consent={selected}
          state={state}
          busy={busy}
          onClose={() => setConsent(undefined)}
          onSubmit={(allow, projects, scopes) =>
            void action(async () => {
              await controlMcp.decide(selected.id, allow, projects, scopes);
              setConsent(undefined);
            })
          }
        />
      )}
      {revoke && (
        <Modal
          title={revoke.client ? "停用客户端" : "撤销项目授权"}
          onClose={() => setRevoke(undefined)}
        >
          <div className="control-dialog">
            {(error || loadError) && (
              <p role="alert" className="control-error">
                {error || loadError}
              </p>
            )}
            <p>
              {revoke.name} 的
              {revoke.client
                ? "全部授权将失效，待批准申请也不能继续"
                : "访问令牌和刷新令牌将立即失效"}
              。
            </p>
            <div className="control-dialog-actions">
              <button
                className="secondary"
                onClick={() => setRevoke(undefined)}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    await controlMcp.revoke(revoke.id, revoke.client);
                    setRevoke(undefined);
                  })
                }
              >
                {revoke.client ? "确认停用" : "确认撤销"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
function RegisterClient({
  client,
  error,
  busy,
  onClose,
  onSubmit,
}: {
  client?: ControlClient;
  error: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (name: string, uris: string[]) => void;
}) {
  const [name, setName] = useState(client?.name || ""),
    [uris, setUris] = useState(client?.redirectUris.join("\n") || "");
  return (
    <Modal title={client ? "修改精确回调" : "登记外部客户端"} onClose={onClose}>
      <form
        className="control-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(
            name.trim(),
            uris
              .split("\n")
              .map((u) => u.trim())
              .filter(Boolean),
          );
        }}
      >
        {error && (
          <p role="alert" className="control-error">
            {error}
          </p>
        )}
        <label>
          客户端名称
          <input
            autoFocus
            aria-label="外部客户端名称"
            value={name}
            disabled={!!client}
            maxLength={100}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          精确回调地址
          <textarea
            aria-label="外部客户端回调地址"
            placeholder="每行一个 HTTPS 或本机回环 HTTP 地址"
            value={uris}
            required
            rows={3}
            onChange={(e) => setUris(e.target.value)}
          />
        </label>
        <p className="form-hint">
          {client && "保存将撤销此客户端的全部原授权、待批准申请与授权码。"}
          客户端名称由你登记，不代表经过第三方身份认证。回调必须与外部客户端配置完全一致，不支持通配地址。
        </p>
        <div className="control-dialog-actions">
          <button className="secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || !name.trim() || !uris.trim()}
          >
            {client ? "保存回调并撤销原授权" : "登记"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
function ConsentDialog({
  error,
  consent,
  state,
  busy,
  onClose,
  onSubmit,
}: {
  error: string;
  consent: ControlConsent;
  state: ControlStatus;
  busy: boolean;
  onClose: () => void;
  onSubmit: (allow: boolean, projects: string[], scopes: string[]) => void;
}) {
  const [projects, setProjects] = useState<string[]>([]),
    [scopes, setScopes] = useState<string[]>([]);
  const toggle = (items: string[], id: string) =>
    items.includes(id) ? items.filter((item) => item !== id) : [...items, id];
  return (
    <Modal title="批准外部访问" onClose={onClose}>
      <div className="control-dialog">
        {error && (
          <p role="alert" className="control-error">
            {error}
          </p>
        )}
        <div className="control-consent-heading">
          <ShieldCheck size={22} />
          <div>
            <strong>{consent.clientName}</strong>
            <small>登记名称 · 请核对回调和权限</small>
          </div>
        </div>
        <dl>
          <dt>客户端标识</dt>
          <dd>{consent.clientId}</dd>
          <dt>回调地址</dt>
          <dd>{consent.redirectUri}</dd>
          <dt>访问资源</dt>
          <dd>{consent.resource}</dd>
        </dl>
        <fieldset>
          <legend>允许的项目</legend>
          {(state.projects || []).map((p) => (
            <label key={p.id} className="control-checkbox">
              <input
                type="checkbox"
                checked={projects.includes(p.id)}
                onChange={() => setProjects(toggle(projects, p.id))}
              />
              <span>
                {p.name}
                <small>{p.filePath || p.root}</small>
              </span>
            </label>
          ))}
          {!state.projects?.length && (
            <p className="form-hint">请先在客户端添加可用项目。</p>
          )}
        </fieldset>
        <fieldset>
          <legend>允许的权限</legend>
          {consent.scopes.map((scope) => (
            <label key={scope} className="control-checkbox">
              <input
                type="checkbox"
                disabled={!state.availableScopes.includes(scope)}
                checked={scopes.includes(scope)}
                onChange={() => setScopes(toggle(scopes, scope))}
              />
              <span>{scopeLabel(scope)}</span>
            </label>
          ))}
        </fieldset>
        <p className="form-hint">
          仅批准勾选的项目与权限，授权最长 30
          天，可随时撤销。文件访问只限所选项目。
        </p>
        <div className="control-dialog-actions">
          <button
            className="secondary"
            disabled={busy}
            onClick={() => onSubmit(false, [], [])}
          >
            拒绝
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              !projects.length ||
              !scopes.length ||
              consent.expiresAt <= Date.now()
            }
            onClick={() => onSubmit(true, projects, scopes)}
          >
            允许所选访问
          </button>
        </div>
      </div>
    </Modal>
  );
}
