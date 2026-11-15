import { useEffect, useState } from "react";
import { Input } from "@lumo/ui";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import type {
  NotificationChannel,
  NotificationKind,
} from "../lib/notifications";
import { Select } from "./Select";
interface Field {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
}
const app: Field[] = [
  { key: "appId", label: "应用 App ID / Client ID" },
  { key: "appSecret", label: "应用 App Secret / Client Secret", secret: true },
];
const fields: Partial<Record<NotificationKind, Field[]>> = {
  feishu: app,
  dingtalk: app,
  slack: [
    { key: "appToken", label: "Socket Mode App Token（xapp）", secret: true },
    { key: "botToken", label: "Bot Token（xoxb）", secret: true },
  ],
  wecom: [
    { key: "botId", label: "智能机器人 Bot ID" },
    { key: "botSecret", label: "智能机器人 Secret", secret: true },
  ],
  "qq-onebot": [
    {
      key: "receiveUrl",
      label: "OneBot 正向 WebSocket 地址（ws:// 或 wss://）",
    },
  ],
};
const guides: Partial<Record<NotificationKind, string>> = {
  wechat:
    "复用扫码建立的 ClawBot 会话，只接受扫码用户的私聊。开启后新收到的文字可直接创建任务。",
  feishu:
    "创建企业自建应用，启用机器人和长连接事件订阅 im.message.receive_v1，授予接收消息和发送消息权限并发布。接收会话填 chat_id（oc_…），授权用户填 open_id（ou_…）。群中需 @当前应用机器人。",
  wecom:
    "创建企业微信智能机器人，选择 API 模式并启用长连接。会话 ID 填群 chatid，私聊填用户 userid；授权用户也使用 userid。",
  dingtalk:
    "创建企业内部应用机器人，启用 Stream 模式和机器人消息回调。会话填 conversationId，授权用户填 senderStaffId（无此字段时使用 senderId）。群中需 @机器人。",
  slack:
    "启用 Socket Mode，App Token 需 connections:write；Bot Token 需 chat:write。订阅 message.im 和 app_mention，邀请机器人加入接收频道。会话填频道 ID / 私聊频道 ID，用户填 U 开头的成员 ID。群中需 @机器人。",
  telegram:
    "使用当前 Bot Token 和 Chat ID 长轮询接收。授权用户填数字 User ID；群中建议使用 /task@机器人用户名。此机器人不能同时由其他服务轮询或启用 Webhook。",
  qq: "使用当前 QQ 官方机器人的网关接收私聊和群 @消息。接收对象沿用上方 OpenID；授权用户私聊填 user_openid，群聊填 member_openid。启用前先完成接收对象识别。",
  "qq-onebot":
    "在 NapCat 等服务中开启 OneBot v11 正向 WebSocket，消息格式选择数组，和上方 HTTP 使用相同访问令牌。授权用户填 QQ 号。群聊需 @当前机器人。",
};
interface Connection {
  channelId: string;
  state: string;
  detail: string;
}
export function ChannelControlSettings({
  value,
  disabled,
  patch,
}: {
  value: NotificationChannel;
  disabled: boolean;
  patch: (key: string, value: string) => void;
}) {
  const agents = useHub((s) => s.agents);
  const detections = useHub((s) => s.detections);
  const workspaces = useHub((s) => s.workspaces);
  const [connection, setConnection] = useState<Connection>();
  const [error, setError] = useState("");
  const on = value.config.controlEnabled === "true";
  useEffect(() => {
    if (!on) return;
    let active = true;
    const refresh = () =>
      void call<Connection[]>("notification_control_status")
        .then((items) => {
          if (active) {
            setConnection(items.find((item) => item.channelId === value.id));
            setError("");
          }
        })
        .catch((e) => {
          if (active) setError(errorText(e));
        });
    refresh();
    const timer = setInterval(refresh, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [on, value.id]);
  if (!guides[value.kind]) return null;
  return (
    <fieldset className="channel-control-settings" disabled={disabled}>
      <legend>聊天任务控制</legend>
      <label className="notification-checkbox">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => patch("controlEnabled", String(e.target.checked))}
        />
        允许从此客户端派发任务
      </label>
      {on && (
        <>
          <p className="notification-help">{guides[value.kind]}</p>
          <label>
            执行 Agent
            <Select
              label="聊天任务 Agent"
              value={value.config.controlAgentId || ""}
              options={agents
                .filter((a) =>
                  detections.some((d) => d.id === a.id && d.installed),
                )
                .map((a) => ({ value: a.id, label: a.name }))}
              onValueChange={(id) => patch("controlAgentId", id)}
            />
          </label>
          <label>
            执行工作区
            <Select
              label="聊天任务工作区"
              value={value.config.controlWorkspaceId || ""}
              options={workspaces
                .filter((w) => !w.hidden)
                .map((w) => ({ value: w.id, label: w.name }))}
              onValueChange={(id) => patch("controlWorkspaceId", id)}
            />
          </label>
          <label>
            执行权限
            <Select
              label="聊天任务权限"
              value={value.config.controlPermissionMode || "ask"}
              options={[
                { value: "ask", label: "每次询问（在 Lumo 确认）" },
                { value: "auto", label: "自动批准常规操作" },
                { value: "full", label: "完全访问" },
              ]}
              onValueChange={(mode) => patch("controlPermissionMode", mode)}
            />
          </label>
          {(fields[value.kind] || []).map((field) => (
            <label key={field.key}>
              {field.label}
              <Input
                aria-label={field.label}
                autoComplete="off"
                spellCheck={false}
                type={field.secret ? "password" : "text"}
                required={
                  !field.optional &&
                  !value.configuredSecrets.includes(field.key)
                }
                value={value.config[field.key] || ""}
                placeholder={
                  value.configuredSecrets.includes(field.key)
                    ? "已保存，留空保留"
                    : undefined
                }
                onChange={(e) => patch(field.key, e.target.value)}
              />
            </label>
          ))}
          {["feishu", "wecom", "dingtalk", "slack"].includes(value.kind) && (
            <label>
              接收任务的会话 ID
              <Input
                aria-label="接收任务的会话 ID"
                required
                value={value.config.controlChatId || ""}
                onChange={(e) => patch("controlChatId", e.target.value)}
              />
            </label>
          )}
          {value.kind === "feishu" && (
            <label className="notification-checkbox">
              <input
                type="checkbox"
                checked={value.config.lark === "true"}
                onChange={(e) => patch("lark", String(e.target.checked))}
              />
              使用国际版 Lark 应用
            </label>
          )}
          {value.kind !== "wechat" && (
            <label>
              允许派发任务的用户 ID
              <textarea
                aria-label="允许派发任务的用户 ID"
                required
                rows={3}
                value={value.config.allowedSenders || ""}
                placeholder="每行一个用户 ID，或用逗号分隔"
                onChange={(e) => patch("allowedSenders", e.target.value)}
              />
            </label>
          )}
          <p className="notification-help">
            直接发送文字创建独立任务；/status 查看状态，/result 查看结果，/stop
            停止，/reply 任务ID 补充内容。只处理开启后收到的新消息，最多同时执行
            3 个聊天任务。权限确认在 Lumo 中完成。
          </p>
          <p className="notification-help" role="status">
            {connection
              ? `${connection.state === "connected" ? "已连接" : connection.state === "error" ? "连接异常" : "连接中"} · ${connection.detail}`
              : "保存渠道后建立接收连接。"}
            {error && ` ${error}`}
          </p>
        </>
      )}
    </fieldset>
  );
}
