import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useEffect, useState } from "react";
import { Loader2, LogIn, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
import { call, errorText, uid } from "../lib/bridge";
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
import { invalidateModelCatalogs } from "../lib/agent-models";
import "../provider-accounts.css";

export function ProviderInstancePicker({
  agent,
  value,
  disabled,
  onChange,
}: {
  agent?: Agent;
  value?: string;
  disabled: boolean;
  onChange: (id?: string) => void;
}) {
  const instances =
    useHub((s) => s.providerInstances)?.filter(
      (item) => item.agentId === agent?.id,
    ) || [];
  if (!agent || (!instances.length && !value)) return null;
  return (
    <Select
      label="选择账号实例"
      value={value || ""}
      disabled={disabled}
      options={[
        { value: "", label: "默认账号" },
        ...instances.map((item) => ({ value: item.id, label: item.name })),
        ...(value && !instances.some((item) => item.id === value)
          ? [{ value, label: "账号已移除，请重新选择" }]
          : []),
      ]}
      onValueChange={(id) => onChange(id || undefined)}
    />
  );
}

export function ProviderAccounts({
  agent,
  onClose,
}: {
  agent: Agent;
  onClose: () => void;
}) {
  const hub = useHub();
  const instances = (hub.providerInstances || []).filter(
    (item) => item.agentId === agent.id,
  );
  const [selected, setSelected] = useState(instances[0]?.id || "");
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Detection>();
  const [login, setLogin] = useState<{
    id: string;
    cwd: string;
    sessionId: string;
  }>();
  const instance = instances.find((item) => item.id === selected);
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
  const read = async () => {
    if (busy || !instance) return;
    setBusy(true);
    setError("");
    try {
      const [result] = await call<Detection[]>("detect_agents", {
        agents: [instanceAgent(agent, hub.providerInstances, instance.id)],
      });
      setStatus(result);
      invalidateModelCatalogs();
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
        hub.sessions.some((session) =>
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
        { agent: instanceAgent(agent, hub.providerInstances, instance.id) },
      );
      const latest = useHub.getState();
      latest.update({
        sessions: invalidateInstanceSessions(
          latest.sessions,
          agent.id,
          instance.id,
        ),
      });
      setLogin(result);
      invalidateModelCatalogs();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`${agent.name} 账号实例`} onClose={onClose}>
      <div className="provider-accounts">
        <p className="form-hint">
          默认账号沿用本机 CLI
          配置。新增账号使用独立登录目录，可分别用于会话和团队成员。
        </p>
        {!supportsInstances(agent) ? (
          <p className="form-error">
            该 CLI 尚未提供已验证的独立账号接入，当前仅使用默认账号。
          </p>
        ) : (
          <>
            <form
              className="provider-account-create"
              onSubmit={(event) => {
                event.preventDefault();
                if (!newName.trim()) return;
                const id = uid();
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
                setSelected(id);
              }}
            />
            {instance ? (
              <>
                <form
                  className="provider-account-create"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!name.trim()) return;
                    hub.update({
                      providerInstances: (hub.providerInstances || []).map(
                        (item) =>
                          item.id === instance.id
                            ? { ...item, name: name.trim() }
                            : item,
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
                    className="primary"
                    disabled={busy}
                    onClick={() => void start()}
                  >
                    {busy ? (
                      <Loader2 size={14} className="spin" />
                    ) : (
                      <LogIn size={14} />
                    )}
                    登录此账号
                  </UiButton>
                  <UiButton
                    className="secondary"
                    disabled={busy}
                    onClick={() => void read()}
                  >
                    <RefreshCw size={14} />
                    检查登录
                  </UiButton>
                  <UiButton
                    className="text-button danger"
                    disabled={busy}
                    onClick={() => {
                      if (
                        hub.sessions.some((session) =>
                          session.messages.some(
                            (message) =>
                              message.providerInstanceId === instance.id &&
                              ["thinking", "approval"].includes(
                                message.status || "",
                              ),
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
                      setLogin(undefined);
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
                {status && (
                  <p
                    className={`agent-readiness ${status.readiness || "unknown"}`}
                    role="status"
                  >
                    {status.detail ||
                      (status.installed
                        ? "CLI 已安装，请检查登录状态。"
                        : "未找到 CLI。")}
                  </p>
                )}
              </>
            ) : (
              <p className="provider-account-default">
                使用 CLI 现有登录。独立账号不会复制或覆盖默认账号的凭据。
              </p>
            )}
            {login && (
              <section
                className="provider-login-terminal"
                aria-label="账号登录终端"
              >
                <header>
                  <span>账号登录终端</span>
                  <UiButton
                    className="icon-button"
                    aria-label="关闭登录终端"
                    onClick={() => setLogin(undefined)}
                  >
                    <X size={14} />
                  </UiButton>
                </header>
                <TerminalPane
                  cwd={login.cwd}
                  terminalId={login.id}
                  sessionId={login.sessionId}
                  visible
                />
              </section>
            )}
          </>
        )}
        {error && (
          <MessageFeedback>{error}</MessageFeedback>
        )}
      </div>
    </Modal>
  );
}
