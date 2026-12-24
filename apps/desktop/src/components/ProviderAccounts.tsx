import { RefreshButton } from "./RefreshButton";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { LogIn, Plus, Save, Trash2, X } from "lucide-react";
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
  onClose,
}: {
  agent: Agent;
  initialInstanceId?: string;
  allowAccountSwitch?: boolean;
  onSelect?: (instanceId?: string) => void;
  onClose: () => void;
}) {
  const saved = useHub((s) => s.providerInstances);
  const instances = (saved || []).filter((item) => item.agentId === agent.id);
  const [activeAccount, setActiveAccount] = useState(
    () => agentSelection(agent.id).providerInstanceId || "",
  );
  const [selected, setSelected] = useState(() => initialInstanceId ?? activeAccount);
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Detection>();
  const [loggingIn, setLoggingIn] = useState(false);
  const mounted = useRef(false);
  const [login, setLogin] = useState<{
    id: string;
    cwd: string;
    sessionId: string;
  }>();
  const instance = instances.find((item) => item.id === selected);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setName(instance?.name || "");
    setStatus(undefined);
    setError("");
  }, [selected, instance?.name]);
  // The login process belongs to this dialog, not to a hidden conversation.
  // Closing/changing the dialog cancels the PTY but retains completed login data.
  useEffect(
    () => () => {
      if (login) void call("terminal_close", { id: login.id }).catch(() => {});
    },
    [login],
  );
  const read = async (refreshQuota = false) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const [result] = await call<Detection[]>("detect_agents", {
        agents: [instanceAgent(agent, useHub.getState().providerInstances, selected || undefined)],
      });
      setStatus(result);
      invalidateModelCatalogs();
      if (refreshQuota && result?.readiness === "ready")
        void refreshAccountQuota({ agentId: agent.id, instanceId: selected || undefined });
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const start = async () => {
    if (busy || !instance) return;
    setBusy(true);
    setError("");
    try {
      if (
        useHub
          .getState()
          .sessions.some((session) =>
            session.messages.some(
              (message) =>
                message.providerInstanceId === instance.id &&
                ["thinking", "approval"].includes(message.status || ""),
            ),
          )
      )
        throw Error("该账号仍有任务执行中，请先停止任务再重新登录。");
      if (login) await call("terminal_close", { id: login.id });
      const result = await call<{ id: string; cwd: string; sessionId: string }>(
        "provider_account_login",
        { agent: instanceAgent(agent, useHub.getState().providerInstances, instance.id) },
      );
      clearAccountQuota(agent.id, instance.id);
      const latest = useHub.getState();
      latest.update({
        sessions: invalidateInstanceSessions(latest.sessions, agent.id, instance.id),
      });
      invalidateModelCatalogs();
      if (!mounted.current) {
        await call("terminal_close", { id: result.id });
        return;
      }
      setStatus(undefined);
      setLoggingIn(true);
      setLogin(result);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`${agent.name} 账号管理`} onClose={onClose}>
      <div className="provider-accounts">
        <p className="form-hint">默认账号沿用 CLI 配置，新增账号使用独立登录目录。</p>
        {!supportsInstances(agent) ? (
          <p className="form-hint">该 CLI 尚未提供已验证的独立账号接入，当前仅使用默认账号。</p>
        ) : (
          <>
            <form
              className="provider-account-create"
              onSubmit={(event) => {
                event.preventDefault();
                if (!newName.trim()) return;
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
                setLogin(undefined);
                setLoggingIn(false);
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
              <UiButton className="secondary" disabled={!newName.trim() || busy}>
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
              disabled={busy}
              onValueChange={(id) => {
                setLogin(undefined);
                setLoggingIn(false);
                setSelected(id);
              }}
            />
            {allowAccountSwitch && (
              <>
                <div className="provider-account-actions">
                  <UiButton
                    className="secondary"
                    disabled={busy || loggingIn}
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
                <p className="form-hint">切换将应用于此 Agent 的普通会话和新会话。</p>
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
                    loading={busy}
                    className="primary"
                    disabled={busy || loggingIn}
                    onClick={() => void start()}
                  >
                    <LogIn size={14} />
                    登录此账号
                  </UiButton>
                  <UiButton
                    className="text-button danger"
                    disabled={busy}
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
                      setLogin(undefined);
                      setLoggingIn(false);
                      setSelected("");
                      invalidateModelCatalogs();
                    }}
                  >
                    <Trash2 size={14} />
                    移除实例
                  </UiButton>
                </div>
                <p className="form-hint">
                  登录在下方终端完成，可按 CLI
                  提示打开浏览器。移除实例会保留本机账号数据；已有会话需重新选择账号。
                </p>
              </>
            ) : (
              <p className="provider-account-default">
                使用本机 CLI 的默认登录。在终端完成默认账号登录后，可在这里检查状态。
              </p>
            )}
            <div className="provider-account-actions">
              <RefreshButton
                className="secondary"
                disabled={busy || loggingIn}
                onRefresh={() => read()}
              >
                检查登录
              </RefreshButton>
              {status && (
                <span className={`agent-readiness ${status.readiness || "unknown"}`} role="status">
                  {status.detail ||
                    (status.installed ? "CLI 已安装，请检查登录状态。" : "未找到 CLI。")}
                </span>
              )}
            </div>
            <AccountQuota
              agentId={agent.id}
              instanceId={selected || undefined}
              disabled={loggingIn}
            />
            {login && (
              <section className="provider-login-terminal" aria-label="账号登录终端">
                <header>
                  <span>账号登录终端</span>
                  <UiButton
                    className="icon-button"
                    aria-label="关闭登录终端"
                    onClick={() => {
                      setLogin(undefined);
                      setLoggingIn(false);
                    }}
                  >
                    <X size={14} />
                  </UiButton>
                </header>
                <TerminalPane
                  cwd={login.cwd}
                  terminalId={login.id}
                  sessionId={login.sessionId}
                  onExit={() => {
                    setLoggingIn(false);
                    void read(true);
                  }}
                  visible
                />
              </section>
            )}
          </>
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
    </Modal>
  );
}
