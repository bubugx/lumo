import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, confirmAction, Input, message, Textarea } from "@lumo/ui";
import { ChevronDown } from "lucide-react";
import { errorText } from "../lib/bridge";
import {
  controlMcp,
  scopeLabel,
  type ControlConsent,
  type ControlStatus,
} from "../lib/control-mcp";

const taskPermissions = {
  "lumo:propose": {
    label: "提交任务",
    description: "可提交待澄清或待执行的任务。待执行任务遵循执行电脑的自动调度设置。",
  },
  "lumo:task-record": {
    label: "登记进度与交付",
    description: "可将外部执行的工作登记为执行中、待审核或已完成，并附上依据。",
  },
};
const isTaskScope = (scope: string): scope is keyof typeof taskPermissions =>
  Object.hasOwn(taskPermissions, scope);
const permissionLabel = (scope: string) =>
  isTaskScope(scope) ? taskPermissions[scope].label : scopeLabel(scope);
const toggle = (selected: string[], value: string) =>
  selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value];

export function ExternalTaskSettings({
  active,
  renderTest,
}: {
  active: boolean;
  renderTest: (running: boolean) => ReactNode;
}) {
  const [status, setStatus] = useState<ControlStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [port, setPort] = useState("38073");
  const [origin, setOrigin] = useState("");
  const [register, setRegister] = useState(false);
  const [clientName, setClientName] = useState("");
  const [callbacks, setCallbacks] = useState("");
  const [consent, setConsent] = useState<ControlConsent>();
  const [projects, setProjects] = useState<NonNullable<ControlStatus["projects"]>>([]);
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [selectedScopes, setSelectedScopes] = useState<string[]>([]);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const clientButton = useRef<HTMLButtonElement>(null);
  const requestHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<"client" | "request">(null);
  const actionPending = useRef(false);
  const readVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++readVersion.current;
    try {
      const next = await controlMcp.status();
      if (version === readVersion.current) {
        setStatus(next);
        setStatusError("");
      }
    } catch (reason) {
      if (version === readVersion.current) setStatusError(errorText(reason));
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    const poll = () => {
      if (!document.hidden && !actionPending.current) void refresh();
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      readVersion.current += 1;
      window.clearInterval(timer);
    };
  }, [active, refresh]);

  useEffect(() => {
    if (!active) return;
    if (register || consent) {
      formHeading.current?.focus();
    } else if (returnFocus.current) {
      const target =
        returnFocus.current === "request" ? requestHeading.current : clientButton.current;
      (target ?? clientButton.current)?.focus();
      returnFocus.current = null;
    }
  }, [active, consent, register]);

  const run = async (work?: () => Promise<unknown>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError("");
    try {
      await work?.();
      await refresh();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  };
  const openConsent = (request: ControlConsent) =>
    run(async () => {
      const current = await controlMcp.status(true);
      if (!current.pending.some((item) => item.id === request.id && item.expiresAt > Date.now()))
        throw Error("授权申请已过期或已处理。");
      returnFocus.current = "request";
      setConsent(request);
      setProjects(current.projects || []);
      setSelectedProjects([]);
      setSelectedScopes([]);
    });
  const resolveConsent = (allow: boolean) =>
    run(async () => {
      if (!consent) return;
      await controlMcp.decide(
        consent.id,
        allow,
        allow ? selectedProjects : [],
        allow ? selectedScopes : [],
      );
      setConsent(undefined);
    });
  const resource = status?.resource;
  const clients = status?.clients.filter((client) => !client.disabled) ?? [];
  const pending =
    status?.pending.filter(
      (request) => request.expiresAt > Date.now() && request.scopes.some(isTaskScope),
    ) ?? [];
  const grants =
    status?.grants.filter(
      (grant) => !grant.revokedAt && grant.expiresAt > Date.now() && grant.scopes.some(isTaskScope),
    ) ?? [];
  const portValid = /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      message(`已复制${label}`, "success");
    } catch (reason) {
      message(errorText(reason), "error");
    }
  };

  return (
    <section aria-label="外部任务接口" className="external-task-settings">
      {!register && !consent && (
        <>
          <section className="external-task-service">
            <div className="external-task-row">
              <div>
                <h3>接口服务</h3>
                <p role="status">
                  {status
                    ? resource
                      ? "接口运行中"
                      : "接口已关闭"
                    : statusError
                      ? "接口状态暂不可用"
                      : "正在读取接口状态…"}
                </p>
              </div>
              <Button
                className={resource ? "secondary" : "primary"}
                disabled={
                  busy || (!status && !statusError) || (!!status && !resource && !portValid)
                }
                onClick={() =>
                  void run(
                    status
                      ? () => controlMcp.toggle(!resource, Number(port), origin.trim())
                      : undefined,
                  )
                }
              >
                {resource ? "关闭接口" : status || !statusError ? "开启接口" : "重试"}
              </Button>
            </div>
            {resource && (
              <dl className="external-task-addresses">
                {[
                  { label: "MCP 地址", url: resource },
                  { label: "HTTP 提交地址", url: new URL("/v1/task-inbox/items", resource).href },
                ].map(({ label, url }) => (
                  <div className="external-task-row" key={label}>
                    <div>
                      <dt>{label}</dt>
                      <dd>
                        <code>{url}</code>
                      </dd>
                    </div>
                    <Button className="secondary" onClick={() => void copy(url, label)}>
                      复制 {label}
                    </Button>
                  </div>
                ))}
              </dl>
            )}
            {status && !resource && (
              <details className="inbox-source-disclosure">
                <summary>
                  端口与 HTTPS 入口
                  <ChevronDown size={14} aria-hidden="true" />
                </summary>
                <div className="inbox-source-detail-body">
                  <div className="external-task-fields external-task-network">
                    <label>
                      <span>本机端口</span>
                      <Input
                        type="number"
                        min={1024}
                        max={65535}
                        value={port}
                        aria-invalid={!portValid}
                        onChange={(event) => setPort(event.target.value)}
                      />
                    </label>
                    <label>
                      <span>外部 HTTPS 入口（可选）</span>
                      <Input
                        type="url"
                        value={origin}
                        placeholder="https://lumo.example.com"
                        onChange={(event) => setOrigin(event.target.value)}
                      />
                    </label>
                  </div>
                  <p>同一台电脑直接使用本机地址。跨设备调用时可填写已配置的 HTTPS 反向代理入口。</p>
                </div>
              </details>
            )}
            {status && !resource && !portValid && (
              <p role="alert" className="external-task-error">
                请在「端口与 HTTPS 入口」中填写 1024–65535 之间的端口。
              </p>
            )}
            {(error || statusError) && (
              <p role="alert" className="external-task-error">
                {error || statusError}
              </p>
            )}
          </section>
          {status && (
            <section className="external-task-clients">
              <div className="external-task-row">
                <div>
                  <h3>外部客户端</h3>
                  <p>为调用方登记 OAuth 回调地址，再用客户端 ID 和接口地址发起连接。</p>
                </div>
                <Button
                  ref={clientButton}
                  className={resource && !clients.length ? "primary" : "secondary"}
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    returnFocus.current = "client";
                    setRegister(true);
                  }}
                >
                  添加客户端
                </Button>
              </div>
              {clients.map((client) => (
                <div className="external-task-row external-task-list-row" key={client.id}>
                  <div>
                    <strong>{client.name}</strong>
                    <p>
                      <code>{client.id}</code>
                    </p>
                  </div>
                  <Button className="secondary" onClick={() => void copy(client.id, "客户端 ID")}>
                    复制客户端 ID
                  </Button>
                </div>
              ))}
            </section>
          )}
          {((resource && clients.length > 0) || pending.length > 0 || grants.length > 0) && (
            <section className="external-task-access">
              <h3 ref={requestHeading} tabIndex={-1}>
                任务授权
              </h3>
              {!pending.length && !grants.length && (
                <p>客户端发起 OAuth 连接后，返回这里选择允许的项目和操作。</p>
              )}
              {pending.map((request) => (
                <div className="external-task-row external-task-list-row" key={request.id}>
                  <div>
                    <strong>{request.clientName}</strong>
                    <p>
                      待批准 · {request.scopes.filter(isTaskScope).map(permissionLabel).join("、")}
                    </p>
                  </div>
                  <Button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void openConsent(request)}
                  >
                    审核接入申请
                  </Button>
                </div>
              ))}
              {grants.map((grant) => (
                <div className="external-task-row external-task-list-row" key={grant.id}>
                  <div>
                    <strong>{grant.clientName}</strong>
                    <p>已授权 · {grant.scopes.map(permissionLabel).join("、")}</p>
                    <ul className="external-task-projects">
                      {grant.projects.map((project) => (
                        <li key={project.id}>
                          {project.name} <code>{project.id}</code>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <Button
                    className="secondary"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await confirmAction(
                          `撤销后，${grant.clientName} 使用这份授权的请求会被拒绝。`,
                          { title: "撤销客户端授权", confirmText: "撤销授权" },
                        )
                      )
                        await run(() => controlMcp.revoke(grant.id, false));
                    }}
                  >
                    撤销授权
                  </Button>
                </div>
              ))}
            </section>
          )}
          {renderTest(!!resource)}
        </>
      )}
      {register && (
        <form
          className="external-task-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await controlMcp.register(
                clientName.trim(),
                callbacks
                  .split("\n")
                  .map((item) => item.trim())
                  .filter(Boolean),
              );
              setRegister(false);
              setClientName("");
              setCallbacks("");
            });
          }}
        >
          <h3 ref={formHeading} tabIndex={-1}>
            添加外部客户端
          </h3>
          <p>回调地址由调用方提供，用于在你批准后将 OAuth 授权结果交还给它。</p>
          <div className="external-task-fields">
            <label>
              <span>客户端名称</span>
              <Input value={clientName} onChange={(event) => setClientName(event.target.value)} />
            </label>
            <label>
              <span>OAuth 回调地址，每行一个</span>
              <Textarea value={callbacks} onChange={(event) => setCallbacks(event.target.value)} />
            </label>
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="inbox-source-actions">
            <Button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setRegister(false)}
            >
              取消
            </Button>
            <Button
              className="primary"
              type="submit"
              disabled={busy || !clientName.trim() || !callbacks.trim()}
            >
              添加客户端
            </Button>
          </div>
        </form>
      )}
      {consent && (
        <div className="external-task-form">
          <h3 ref={formHeading} tabIndex={-1}>
            审核 {consent.clientName} 的接入申请
          </h3>
          <p>授权有效期间，客户端可凭令牌调用你选中的项目和操作。</p>
          <p>
            OAuth 回调地址 <code>{consent.redirectUri}</code>
          </p>
          <fieldset className="external-task-fields" disabled={busy}>
            <legend>允许提交到哪些项目</legend>
            {projects.map((project) => (
              <label className="external-task-checkbox" key={project.id}>
                <Input
                  type="checkbox"
                  checked={selectedProjects.includes(project.id)}
                  onChange={() => setSelectedProjects((items) => toggle(items, project.id))}
                />
                <span>
                  {project.name} <code>{project.id}</code>
                </span>
              </label>
            ))}
            {!projects.length && <p className="form-hint">请先添加可用项目。</p>}
          </fieldset>
          <fieldset className="external-task-fields" disabled={busy}>
            <legend>允许哪些操作</legend>
            {consent.scopes.filter(isTaskScope).map((scope) => (
              <label className="external-task-checkbox" key={scope}>
                <Input
                  type="checkbox"
                  checked={selectedScopes.includes(scope)}
                  onChange={() => setSelectedScopes((items) => toggle(items, scope))}
                />
                <span>
                  {taskPermissions[scope].label}
                  <small>{taskPermissions[scope].description}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <div className="inbox-source-actions">
            <Button className="secondary" disabled={busy} onClick={() => setConsent(undefined)}>
              返回
            </Button>
            <Button
              className="secondary"
              disabled={busy}
              onClick={() => void resolveConsent(false)}
            >
              拒绝申请
            </Button>
            <Button
              className="primary"
              disabled={busy || !selectedProjects.length || !selectedScopes.length}
              onClick={() => void resolveConsent(true)}
            >
              授权客户端
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
