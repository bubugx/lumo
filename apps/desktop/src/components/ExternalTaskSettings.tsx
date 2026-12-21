import { useCallback, useEffect, useRef, useState } from "react";
import { Button, confirmAction, Input, Textarea } from "@lumo/ui";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import {
  controlMcp,
  scopeLabel,
  type ControlConsent,
  type ControlStatus,
} from "../lib/control-mcp";
import { Modal, ModalForm } from "./Modal";

const taskScopes = ["lumo:propose", "lumo:task-record"];
const isTaskScope = (scope: string) => taskScopes.includes(scope);
const toggle = (selected: string[], value: string) =>
  selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value];

export function ExternalTaskSettings() {
  const agents = useHub((hub) => hub.agents);
  const [status, setStatus] = useState<ControlStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [port, setPort] = useState("38073");
  const [origin, setOrigin] = useState("");
  const [register, setRegister] = useState(false);
  const [clientName, setClientName] = useState("");
  const [callbacks, setCallbacks] = useState("");
  const [consent, setConsent] = useState<ControlConsent>();
  const [projects, setProjects] = useState<NonNullable<ControlStatus["projects"]>>([]);
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [selectedScopes, setSelectedScopes] = useState<string[]>([]);
  const actionPending = useRef(false);
  const readVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++readVersion.current;
    const next = await controlMcp.status();
    if (version === readVersion.current) setStatus(next);
  }, []);
  useEffect(() => {
    let active = true;
    const poll = () => {
      if (!document.hidden && !actionPending.current) {
        void refresh().catch((reason) => {
          if (active) setError(errorText(reason));
        });
      }
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      active = false;
      readVersion.current += 1;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const run = async (work: () => Promise<unknown>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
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
  const pending = status?.pending.filter(
    (request) => request.expiresAt > Date.now() && request.scopes.some(isTaskScope),
  );
  const grants = status?.grants.filter(
    (grant) => !grant.revokedAt && grant.expiresAt > Date.now() && grant.scopes.some(isTaskScope),
  );

  return (
    <section aria-label="外部任务接口" className="external-task-settings">
      <section className="setting-section">
        <div className="setting-row">
          <div>
            <h3>外部任务接口</h3>
            <p className="form-hint">让已授权的脚本或服务通过 MCP 或 HTTP 接入任务收件箱。</p>
          </div>
          <Button
            className={resource ? "secondary" : "primary"}
            disabled={
              busy ||
              !status ||
              (!resource && (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535))
            }
            onClick={() =>
              void run(() => controlMcp.toggle(!resource, Number(port), origin.trim()))
            }
          >
            {resource ? "关闭接口" : "开启接口"}
          </Button>
        </div>
        {resource ? (
          <div className="setting-row">
            <code>{resource}</code>
            <Button
              className="secondary"
              disabled={busy}
              onClick={() => void run(() => navigator.clipboard.writeText(resource))}
            >
              复制接口地址
            </Button>
          </div>
        ) : (
          <div className="external-task-fields">
            <label>
              <span>本机端口</span>
              <Input
                type="number"
                min={1024}
                max={65535}
                value={port}
                onChange={(event) => setPort(event.target.value)}
              />
            </label>
            <label>
              <span>外部 HTTPS 入口（可选）</span>
              <Input
                type="url"
                value={origin}
                onChange={(event) => setOrigin(event.target.value)}
              />
            </label>
          </div>
        )}
      </section>
      <section className="setting-section">
        <div className="setting-row">
          <h3>接入客户端</h3>
          <Button
            className="secondary"
            disabled={busy || !status}
            onClick={() => {
              setError("");
              setRegister(true);
            }}
          >
            登记客户端
          </Button>
        </div>
        {status?.clients
          .filter((client) => !client.disabled)
          .map((client) => (
            <div className="setting-row" key={client.id}>
              <div>
                <strong>{client.name}</strong>
                <p className="form-hint">
                  <code>{client.id}</code>
                </p>
              </div>
              <Button
                className="secondary"
                disabled={busy}
                onClick={() => void run(() => navigator.clipboard.writeText(client.id))}
              >
                复制客户端 ID
              </Button>
            </div>
          ))}
      </section>
      <section className="setting-section">
        <h3>待审批与已授权</h3>
        {!pending?.length && !grants?.length && (
          <p className="form-hint">暂无任务接入申请或授权。</p>
        )}
        {pending?.map((request) => (
          <div className="setting-row" key={request.id}>
            <div>
              <strong>{request.clientName}</strong>
              <p className="form-hint">
                {request.scopes.filter(isTaskScope).map(scopeLabel).join("、")}
              </p>
            </div>
            <Button className="secondary" disabled={busy} onClick={() => void openConsent(request)}>
              查看申请
            </Button>
          </div>
        ))}
        {grants?.map((grant) => (
          <div className="setting-row" key={grant.id}>
            <div>
              <strong>{grant.clientName}</strong>
              <p className="form-hint">{grant.scopes.map(scopeLabel).join("、")}</p>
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
                  await confirmAction(`撤销 ${grant.clientName} 的这份授权？`, {
                    title: "撤销授权",
                    confirmText: "撤销",
                  })
                )
                  await run(() => controlMcp.revoke(grant.id, false));
              }}
            >
              撤销
            </Button>
          </div>
        ))}
      </section>
      <details className="setting-section external-task-identifiers">
        <summary>执行器 ID</summary>
        {agents.length ? (
          <ul className="external-task-projects">
            {agents.map((agent) => (
              <li key={agent.id}>
                {agent.name} <code>{agent.id}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="form-hint">暂无执行器配置。</p>
        )}
      </details>
      {error && !register && !consent && <p role="alert">{error}</p>}
      {register && (
        <Modal
          title="登记外部客户端"
          onClose={() => {
            if (!busy) setRegister(false);
          }}
        >
          <ModalForm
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
            <div className="external-task-fields">
              <label>
                <span>客户端名称</span>
                <Input value={clientName} onChange={(event) => setClientName(event.target.value)} />
              </label>
              <label>
                <span>OAuth 回调地址，每行一个</span>
                <Textarea
                  value={callbacks}
                  onChange={(event) => setCallbacks(event.target.value)}
                />
              </label>
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="modal-actions">
              <Button className="secondary" disabled={busy} onClick={() => setRegister(false)}>
                取消
              </Button>
              <Button
                className="primary"
                type="submit"
                disabled={busy || !clientName.trim() || !callbacks.trim()}
              >
                登记
              </Button>
            </div>
          </ModalForm>
        </Modal>
      )}
      {consent && (
        <Modal
          title={`批准 ${consent.clientName} 的任务接入`}
          onClose={() => {
            if (!busy) setConsent(undefined);
          }}
        >
          <p className="form-hint">{consent.redirectUri}</p>
          <fieldset className="external-task-fields" disabled={busy}>
            <legend>选择允许访问的项目</legend>
            {projects.map((project) => (
              <label className="device-task-checkbox" key={project.id}>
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
            <legend>选择允许的权限</legend>
            {consent.scopes.filter(isTaskScope).map((scope) => (
              <label className="device-task-checkbox" key={scope}>
                <Input
                  type="checkbox"
                  checked={selectedScopes.includes(scope)}
                  onChange={() => setSelectedScopes((items) => toggle(items, scope))}
                />
                {scopeLabel(scope)}
              </label>
            ))}
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <div className="modal-actions">
            <Button
              className="secondary"
              disabled={busy}
              onClick={() => void resolveConsent(false)}
            >
              拒绝
            </Button>
            <Button
              className="primary"
              disabled={busy || !selectedProjects.length || !selectedScopes.length}
              onClick={() => void resolveConsent(true)}
            >
              批准
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
