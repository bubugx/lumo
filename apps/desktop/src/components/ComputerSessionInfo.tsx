import { useEffect, useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { ChevronDown, Monitor, X } from "lucide-react";
import type { RemoteSessionEnvironment } from "@lumo/protocol/remote-types";
import {
  computerRequest,
  useComputerConnection,
  useComputerWorkspace,
  type ComputerSessionTarget,
} from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { Popover } from "./Popover";

export function ComputerSessionInfo({
  target,
  name,
}: {
  target: ComputerSessionTarget;
  name: string;
}) {
  const [open, setOpen] = useState(false);
  const [environment, setEnvironment] = useState<RemoteSessionEnvironment>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const connection = useComputerConnection(target.deviceId);
  const managed = useComputerWorkspace((state) =>
    state.computers.some((computer) => computer.id === target.deviceId),
  );
  const authorized = managed && connection?.authorization !== "revoked";
  const online = authorized && connection?.status === "connected";
  const label = `查看 ${name} 的会话环境`;
  useEffect(() => {
    let active = true;
    if (!authorized) {
      setEnvironment(undefined);
      return;
    }
    if (!open || !online || !target.sessionId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    void computerRequest<RemoteSessionEnvironment>(target.deviceId, "session_environment", {
      sessionId: target.sessionId,
    })
      .then(
        (value) => {
          if (active) setEnvironment(value);
        },
        (error) => {
          if (active) setError(errorText(error));
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, online, authorized, target.deviceId, target.sessionId, retry]);
  const sync = environment?.checkedAt || connection?.snapshot.updated;
  const permission =
    environment?.permissionMode === "full"
      ? "完全访问"
      : environment?.permissionMode === "auto"
        ? "自动审批"
        : environment
          ? "请求批准"
          : "尚未取回";
  return (
    <Popover
      label={label}
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="start"
      className="computer-environment-popover"
      trigger={
        <Button className="plain computer-session-source" aria-label={label}>
          <Monitor size={13} aria-hidden="true" />
          <span>{name}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </Button>
      }
    >
      <div className="computer-environment-heading">
        <strong>{name}</strong>
        <Button
          className="plain icon-button"
          aria-label="关闭会话环境"
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </Button>
      </div>
      <p className="inbox-muted">
        {authorized
          ? online
            ? "已连接 · 已授权远程跟进"
            : "暂时无法连接 · 已保留授权"
          : "授权已失效"}
        {sync && authorized
          ? ` · ${new Date(sync).toLocaleTimeString("zh-CN", { hour12: false })}`
          : ""}
      </p>
      {authorized && (
        <>
          {!online && environment && <p>以下为上次读取的环境，当前执行状态待核对。</p>}
          {loading && <p role="status">正在读取执行电脑的环境…</p>}
          {error && <MessageFeedback>{error}</MessageFeedback>}
          {!target.sessionId && <p>发送首条消息后，可查看这个会话的项目目录与执行环境。</p>}
          {environment && (
            <dl className="computer-environment-fields">
              <dt>来源电脑</dt>
              <dd>
                {environment.computer?.name || "名称未取回"}
                <small>{environment.computer?.id || "身份未取回"}</small>
              </dd>
              <dt>项目</dt>
              <dd>
                {environment.project.name ||
                  (environment.project.id ? "项目名称未取回" : "独立会话")}
              </dd>
              <dt>完整目录</dt>
              <dd>{environment.project.directory || "目录暂不可用"}</dd>
              <dt>执行器</dt>
              <dd>{environment.executor.name || environment.executor.id || "执行器暂不可用"}</dd>
              <dt>模型</dt>
              <dd>{environment.executor.model || "未指定（使用执行器默认配置）"}</dd>
              <dt>访问权限</dt>
              <dd>{permission}</dd>
              <dt>本次执行</dt>
              <dd>
                {environment.run.busy ? "正在执行" : "当前没有执行"}
                {environment.run.token && <small>{environment.run.token}</small>}
              </dd>
              <dt>源端授权</dt>
              <dd>{environment.authorized ? "已授权" : "未授权"}</dd>
            </dl>
          )}
          {target.sessionId && (
            <Button
              className="plain"
              disabled={!online || loading}
              onClick={() => setRetry((value) => value + 1)}
            >
              重新读取环境
            </Button>
          )}
        </>
      )}
    </Popover>
  );
}
