import { RefreshButton } from "./RefreshButton";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, LogIn, Plus, Save, Trash2 } from "lucide-react";
import { call, errorText, uid } from "../lib/bridge";
import { clearAccountQuota, refreshAccountQuota } from "../lib/account-quota";
import {
  instanceAgent,
  supportsInstances,
  invalidateInstanceSessions,
} from "../lib/provider-instances";
import { useHub } from "../lib/store";
import type { Agent, Detection } from "../lib/types";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { TerminalPane } from "./TerminalPane";
import { AccountQuota } from "./AccountQuota";
import { invalidateModelCatalogs } from "../lib/agent-models";
import { agentSelection, rememberAgentSelection } from "../lib/agent-selection";
import { providerAccountSelection } from "../lib/provider-account-selection";
import { useTerminals, watchTerminals } from "../lib/tool-resources";
import "../provider-accounts.less";

export function ProviderInstancePicker({
  agent,
  value,
  disabled,
  label = "选择账号实例",
  className,
  onChange,
  onManage,
}: {
  agent?: Agent;
  value?: string;
  disabled: boolean;
  label?: string;
  className?: string;
  onChange: (id?: string) => void;
  onManage?: () => void;
}) {
  const saved = useHub((s) => s.providerInstances);
  const [managing, setManaging] = useState(false);
  if (!agent || (!supportsInstances(agent) && !value)) return null;
  const instances = saved?.filter((item) => item.agentId === agent.id) || [];
  return (
    <>
      <Select
        label={label}
        className={className}
        value={value || ""}
        disabled={disabled}
        options={[
          { value: "", label: "默认账号" },
          ...instances.map((item) => ({ value: item.id, label: item.name })),
          ...(value && !instances.some((item) => item.id === value)
            ? [{ value, label: "账号已移除，请重新选择" }]
            : []),
          ...(supportsInstances(agent) ? [{ value: "manage", label: "管理账号…" }] : []),
        ]}
        onValueChange={(id) => {
          if (id === "manage") {
            if (onManage) onManage();
            else setManaging(true);
          } else onChange(id || undefined);
        }}
      />
      {managing && supportsInstances(agent) && (
        <ProviderAccounts
          key={agent.id}
          agent={agent}
          initialInstanceId={value}
          onClose={() => setManaging(false)}
        />
      )}
    </>
  );
}

export function ProviderAccounts({
  agent,
  initialInstanceId,
  allowAccountSwitch = false,
  onSelect,
  launchLogin = false,
  onClose,
}: {
  agent: Agent;
  initialInstanceId?: string;
  allowAccountSwitch?: boolean;
  onSelect?: (instanceId?: string) => void;
  launchLogin?: boolean;
  onClose: () => void;
}) {
  const saved = useHub((s) => s.providerInstances);
  const instances = (saved || []).filter((item) => item.agentId === agent.id);
  const [activeAccount, setActiveAccount] = useState(() =>
    supportsInstances(agent) ? agentSelection(agent.id).providerInstanceId || "" : "",
  );
  const [selected, setSelected] = useState(() =>
    supportsInstances(agent) && !launchLogin ? (initialInstanceId ?? activeAccount) : "",
  );
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Detection>();
  const [auth, setAuth] = useState<{
    hint: string;
    interactive: boolean;
    canLogout: boolean;
    menu?: string;
  } | null>();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [resultHint, setResultHint] = useState("");
  const hasInstances = supportsInstances(agent);
  const [loggingIn, setLoggingIn] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const loginDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (detailsOpen) loginDetails.current?.scrollIntoView({ block: "nearest" });
  }, [detailsOpen]);
  const mounted = useRef(false);
  const loginTerminal = useRef<string>(undefined);
  const launched = useRef(false);
  const [login, setLogin] = useState<{
    id: string;
    cwd: string;
    sessionId: string;
    signOut: boolean;
  }>();
  const exitSuccess = useTerminals(
    (state) => state.items.find((item) => item.id === login?.id)?.exitSuccess,
  );
  useEffect(() => {
    if (login?.id) return watchTerminals();
  }, [login?.id]);
  const instance = instances.find((item) => item.id === selected);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const id = loginTerminal.current;
      if (id) void call("terminal_close", { id }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    setName(instance?.name || "");
  }, [instance?.name]);
  useEffect(() => {
    let active = true;
    setStatus(undefined);
    setAuth(undefined);
    setConfirmLogout(false);
    setResultHint("");
    setError("");
    if (!selected) setStatus(useHub.getState().detections.find((entry) => entry.id === agent.id));
    const current = { ...agent, instanceId: instance?.id };
    void call<typeof auth>("provider_account_options", { agent: current })
      .then((value) => {
        if (active) setAuth(value === undefined ? null : value);
      })
      .catch((cause) => {
        if (active) {
          setAuth(null);
          setError(errorText(cause));
        }
      });
    return () => {
      active = false;
    };
  }, [agent, instance?.id, selected]);
  const closeLogin = useCallback(async () => {
    const id = loginTerminal.current;
    if (!id) return;
    loginTerminal.current = undefined;
    try {
      await call("terminal_close", { id });
    } catch (cause) {
      if (mounted.current) loginTerminal.current = id;
      throw cause;
    }
  }, []);
  const dismissLogin = (cancel = false) => {
    if (cancel) setBusy(true);
    void closeLogin()
      .then(() => {
        setLogin(undefined);
        setLoggingIn(false);
        if (cancel) {
          setError("");
          setResultHint("已取消认证。");
        }
      })
      .catch((cause) => setError(errorText(cause)))
      .finally(() => {
        if (cancel) setBusy(false);
      });
  };
  const read = useCallback(
    async (refreshQuota = false) => {
      setBusy(true);
      if (!refreshQuota) setError("");
      try {
        const [result] = await call<Detection[]>("detect_agents", {
          agents: [
            instanceAgent(agent, useHub.getState().providerInstances, selected || undefined),
          ],
        });
        if (!mounted.current) return;
        setStatus(result);
        invalidateModelCatalogs();
        if (!selected && result) {
          useHub.setState((state) => ({
            detections: state.detections.some((item) => item.id === agent.id)
              ? state.detections.map((item) => (item.id === agent.id ? result : item))
              : [...state.detections, result],
          }));
        }
        if (refreshQuota && hasInstances && result?.readiness === "ready")
          void refreshAccountQuota({ agentId: agent.id, instanceId: selected || undefined });
        return result;
      } catch (error) {
        setError(errorText(error));
      } finally {
        setBusy(false);
      }
    },
    [agent, hasInstances, selected],
  );
  useEffect(() => {
    if (!login || !loggingIn || loginTerminal.current !== login.id || exitSuccess == null) return;
    setLoggingIn(false);
    void read(exitSuccess).then((result) => {
      if (!exitSuccess || !mounted.current || loginTerminal.current !== login.id) return;
      if (auth?.interactive) {
        setResultHint("认证命令已结束，模型访问权限将在执行任务时验证。");
      } else if (result?.readiness === (login.signOut ? "login_required" : "ready")) {
        const hub = useHub.getState();
        hub.update({ sessions: invalidateInstanceSessions(hub.sessions, agent.id, instance?.id) });
        setResultHint(login.signOut ? "已退出登录。" : "账号认证已完成。");
      }
    });
    if (!exitSuccess) setError("认证未完成。可展开认证详情查看原因后重试。");
  }, [agent.id, auth?.interactive, exitSuccess, instance?.id, loggingIn, login, read]);
  const start = useCallback(
    async (signOut = false) => {
      if (busy || loggingIn || !auth || (selected && !instance)) return;
      setBusy(true);
      setError("");
      setResultHint("");
      setConfirmLogout(false);
      try {
        await closeLogin();
        setLogin(undefined);
        const result = await call<{ id: string; cwd: string; sessionId: string }>(
          "provider_account_login",
          {
            agent: instanceAgent(agent, useHub.getState().providerInstances, instance?.id),
            signOut,
          },
        );
        if (!mounted.current) {
          await call("terminal_close", { id: result.id });
          return;
        }
        loginTerminal.current = result.id;
        clearAccountQuota(agent.id, instance?.id);
        setDetailsOpen(false);
        setLoggingIn(true);
        setLogin({ ...result, signOut });
      } catch (error) {
        setError(errorText(error));
      } finally {
        setBusy(false);
      }
    },
    [agent, auth, busy, closeLogin, instance, loggingIn, selected],
  );
  useEffect(() => {
    if (!launchLogin || !auth || launched.current) return;
    launched.current = true;
    void start();
  }, [auth, launchLogin, start]);
  const accountHint =
    auth === null
      ? "请通过 CLI 或服务提供方管理认证。"
      : auth?.interactive
        ? auth.hint
        : !selected
          ? "可沿用现有 CLI 登录、API Key 或自定义模型配置。"
          : "";
  return (
    <Modal title={`${agent.name} 账号管理`} className="provider-accounts-modal" onClose={onClose}>
      <div className="provider-accounts">
        {(accountHint || hasInstances) && (
          <div className="provider-account-intro">
            {accountHint && <p className="form-hint">{accountHint}</p>}
            {hasInstances && <p className="form-hint">新增账号的登录信息单独保存。</p>}
          </div>
        )}
        {hasInstances && (
          <>
            <form
              className="provider-account-create"
              onSubmit={(event) => {
                event.preventDefault();
                if (!newName.trim() || busy || loggingIn) return;
                const id = uid();
                const hub = useHub.getState();
                hub.update({
                  providerInstances: [
                    ...(hub.providerInstances || []),
                    {
                      id,
                      agentId: agent.id,
                      name: newName.trim(),
                      createdAt: Date.now(),
                    },
                  ],
                });
                dismissLogin();
                setSelected(id);
                setNewName("");
              }}
            >
              <UiInput
                aria-label="新账号名称"
                placeholder="例如：工作账号"
                value={newName}
                maxLength={80}
                onChange={(event) => setNewName(event.target.value)}
              />
              <UiButton className="secondary" disabled={!newName.trim() || busy || loggingIn}>
                <Plus size={14} />
                新增账号
              </UiButton>
            </form>
            <Select
              label="管理账号实例"
              value={selected}
              options={[
                { value: "", label: "本机默认账号" },
                ...instances.map((item) => ({
                  value: item.id,
                  label: item.name,
                })),
              ]}
              disabled={busy || loggingIn}
              onValueChange={(id) => {
                dismissLogin();
                setSelected(id);
              }}
            />
            {allowAccountSwitch && (
              <>
                <div className="provider-account-actions">
                  <UiButton
                    className="secondary"
                    disabled={busy || loggingIn || (!!selected && status?.readiness !== "ready")}
                    onClick={() => {
                      try {
                        const hub = useHub.getState();
                        const instanceId = selected || undefined;
                        const patch = providerAccountSelection(hub, agent.id, instanceId);
                        hub.update(patch);
                        rememberAgentSelection({
                          agentId: agent.id,
                          ...agentSelection(agent.id),
                          providerInstanceId: instanceId,
                          nativeModel: undefined,
                          reasoningEffort: undefined,
                        });
                        setActiveAccount(selected);
                        setError("");
                        invalidateModelCatalogs();
                      } catch (cause) {
                        setError(errorText(cause));
                      }
                    }}
                  >
                    使用此账号
                  </UiButton>
                  <span className="form-hint" role="status">
                    当前使用：
                    {instances.find((item) => item.id === activeAccount)?.name ||
                      (activeAccount ? "账号已移除，请重新选择" : "本机默认账号")}
                  </span>
                </div>
                <p className="form-hint">
                  独立账号需通过登录检查才能启用。切换将应用于此 Agent 的普通会话和新会话。
                </p>
              </>
            )}
            {onSelect && (
              <UiButton
                className="secondary"
                disabled={busy || loggingIn}
                onClick={() => onSelect(selected || undefined)}
              >
                为本次连接选择此账号
              </UiButton>
            )}
            {instance ? (
              <>
                <form
                  className="provider-account-create"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!name.trim()) return;
                    const hub = useHub.getState();
                    hub.update({
                      providerInstances: (hub.providerInstances || []).map((item) =>
                        item.id === instance.id ? { ...item, name: name.trim() } : item,
                      ),
                    });
                  }}
                >
                  <UiInput
                    aria-label="账号实例名称"
                    value={name}
                    maxLength={80}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <UiButton
                    className="secondary"
                    disabled={!name.trim() || name.trim() === instance.name}
                  >
                    <Save size={14} />
                    保存名称
                  </UiButton>
                </form>
                <div className="provider-account-actions">
                  <UiButton
                    className="text-button danger"
                    disabled={busy || loggingIn}
                    onClick={() => {
                      const hub = useHub.getState();
                      if (
                        hub.sessions.some((session) =>
                          session.messages.some(
                            (message) =>
                              message.providerInstanceId === instance.id &&
                              ["thinking", "approval"].includes(message.status || ""),
                          ),
                        )
                      ) {
                        setError("该账号仍有任务执行中，请先停止任务再移除。");
                        return;
                      }
                      hub.update({
                        providerInstances: (hub.providerInstances || []).filter(
                          (item) => item.id !== instance.id,
                        ),
                      });
                      clearAccountQuota(agent.id, instance.id);
                      dismissLogin();
                      setSelected("");
                      invalidateModelCatalogs();
                    }}
                  >
                    <Trash2 size={14} />
                    移除实例
                  </UiButton>
                </div>
                <p className="form-hint">移除实例会保留本机账号数据；已有会话需重新选择账号。</p>
              </>
            ) : null}
          </>
        )}
        {auth && (!selected || instance) && (
          <>
            <div className="provider-account-actions provider-auth-actions">
              {confirmLogout ? (
                <>
                  <UiButton
                    className="secondary"
                    disabled={busy}
                    onClick={() => setConfirmLogout(false)}
                  >
                    取消
                  </UiButton>
                  <UiButton
                    className="text-button danger"
                    disabled={busy}
                    onClick={() => void start(true)}
                  >
                    确认退出登录
                  </UiButton>
                </>
              ) : (
                <>
                  <UiButton
                    className="primary"
                    disabled={busy || loggingIn}
                    onClick={() => void start()}
                  >
                    <LogIn size={14} />
                    {auth.interactive
                      ? "打开认证设置"
                      : status?.readiness === "ready"
                        ? "重新登录"
                        : instance
                          ? "登录此账号"
                          : "登录账号"}
                  </UiButton>
                  {auth.canLogout && (
                    <UiButton
                      className="secondary"
                      disabled={busy || loggingIn || status?.readiness === "login_required"}
                      onClick={() => setConfirmLogout(true)}
                    >
                      退出登录
                    </UiButton>
                  )}
                  <RefreshButton
                    className="secondary provider-auth-refresh"
                    disabled={busy || loggingIn}
                    onRefresh={() => read()}
                  >
                    检查登录
                  </RefreshButton>
                </>
              )}
            </div>
            {resultHint && (
              <p className="form-hint" role="status">
                {resultHint}
              </p>
            )}
            {status && !loggingIn && (
              <p className="form-hint" role="status">
                {status.detail || (status.installed ? "CLI 已安装。" : "未找到 CLI。")}
              </p>
            )}
            {hasInstances && (
              <AccountQuota
                agentId={agent.id}
                instanceId={selected || undefined}
                disabled={loggingIn}
              />
            )}
            {login && (
              <section className="provider-login" aria-label="CLI 认证">
                <header>
                  <div>
                    <strong role="status">
                      {loggingIn
                        ? login.signOut
                          ? "正在退出登录"
                          : auth.interactive
                            ? "认证设置已启动"
                            : "正在等待授权"
                        : busy
                          ? "正在复查登录状态"
                          : "认证命令已结束"}
                    </strong>
                    {loggingIn && !login.signOut && (
                      <p className="form-hint">
                        {auth.interactive
                          ? "展开详情，按 CLI 提示操作。"
                          : "请在浏览器授权。登录链接或验证码可在详情中查看。"}
                      </p>
                    )}
                  </div>
                  {loggingIn && (
                    <UiButton
                      className="secondary"
                      disabled={busy}
                      onClick={() => dismissLogin(true)}
                    >
                      取消认证
                    </UiButton>
                  )}
                </header>
                <details
                  ref={loginDetails}
                  open={detailsOpen}
                  onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
                >
                  <summary>
                    <ChevronDown size={14} aria-hidden />
                    认证详情
                  </summary>
                  {detailsOpen && (
                    <div className="provider-login-terminal" aria-label="账号登录终端">
                      {auth.menu && loggingIn && (
                        <div className="provider-login-menu">
                          <UiButton
                            className="secondary"
                            onClick={() =>
                              void call("terminal_write", {
                                id: login.id,
                                data: auth.menu + "\r",
                              }).catch((cause) => setError(errorText(cause)))
                            }
                          >
                            打开登录菜单
                          </UiButton>
                        </div>
                      )}
                      <TerminalPane
                        cwd={login.cwd}
                        terminalId={login.id}
                        sessionId={login.sessionId}
                        visible
                      />
                    </div>
                  )}
                </details>
              </section>
            )}
          </>
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
    </Modal>
  );
}
