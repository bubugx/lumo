import { getLocale, t as translate } from "../lib/i18n";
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
  const label = translate("查看 {0} 的会话环境", "View session environment for {0}", name);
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
      ? translate("完全访问", "Full access")
      : environment?.permissionMode === "auto"
        ? translate("自动审批", "Auto-approve")
        : environment
          ? translate("请求批准", "Composer Controls")
          : translate("尚未取回", "Not yet retrieved");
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
          aria-label={translate("关闭会话环境", "Close Session Environment")}
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </Button>
      </div>
      <p className="inbox-muted">
        {authorized
          ? online
            ? translate("已连接 · 已授权远程跟进", "Connected · Remotely authorized follow-up")
            : translate(
                "暂时无法连接 · 已保留授权",
                "Could not connect for the moment. Delegation reserved.",
              )
          : translate("授权已失效", "The authorization has expired.")}
        {sync && authorized
          ? ` · ${new Date(sync).toLocaleTimeString(getLocale(), { hour12: false })}`
          : ""}
      </p>
      {authorized && (
        <>
          {!online && environment && (
            <p>
              {translate(
                "以下为上次读取的环境，当前执行状态待核对。",
                "The following are the environments that were last read and the current status of implementation is to be verified.",
              )}
            </p>
          )}
          {loading && (
            <p role="status">
              {translate("正在读取执行电脑的环境…", "Reading an executable environment...")}
            </p>
          )}
          {error && <MessageFeedback>{error}</MessageFeedback>}
          {!target.sessionId && (
            <p>
              {translate(
                "发送首条消息后，可查看这个会话的项目目录与执行环境。",
                "After sending the first message, you can see the directory and execution environment of this session.",
              )}
            </p>
          )}
          {environment && (
            <dl className="computer-environment-fields">
              <dt>{translate("来源电脑", "Source computers")}</dt>
              <dd>
                {environment.computer?.name || translate("名称未取回", "Name not retrieved")}
                <small>
                  {environment.computer?.id || translate("身份未取回", "Identity not recovered")}
                </small>
              </dd>
              <dt>{translate("项目", "Project")}</dt>
              <dd>
                {environment.project.name ||
                  (environment.project.id
                    ? translate("项目名称未取回", "Item name not retrieved")
                    : translate("独立会话", "Computer Conversation"))}
              </dd>
              <dt>{translate("完整目录", "Full Directory")}</dt>
              <dd>
                {environment.project.directory ||
                  translate("目录暂不可用", "Directory not available")}
              </dd>
              <dt>{translate("执行器", "Agent")}</dt>
              <dd>
                {environment.executor.name ||
                  environment.executor.id ||
                  translate("执行器暂不可用", "Executor is not available")}
              </dd>
              <dt>{translate("模型", "Model Information")}</dt>
              <dd>
                {environment.executor.model ||
                  translate(
                    "未指定（使用执行器默认配置）",
                    "Not specified (using executor default configuration)",
                  )}
              </dd>
              <dt>{translate("访问权限", "Access Rights")}</dt>
              <dd>{permission}</dd>
              <dt>{translate("本次执行", "This execution")}</dt>
              <dd>
                {environment.run.busy
                  ? translate("正在执行", "Running")
                  : translate("当前没有执行", "Not currently implemented")}
                {environment.run.token && <small>{environment.run.token}</small>}
              </dd>
              <dt>{translate("源端授权", "Source authorization")}</dt>
              <dd>
                {environment.authorized
                  ? translate("已授权", "Authorized")
                  : translate("未授权", "Unauthorized")}
              </dd>
            </dl>
          )}
          {target.sessionId && (
            <Button
              className="plain"
              disabled={!online || loading}
              onClick={() => setRetry((value) => value + 1)}
            >
              {translate("重新读取环境", "Reread Environment")}
            </Button>
          )}
        </>
      )}
    </Popover>
  );
}
