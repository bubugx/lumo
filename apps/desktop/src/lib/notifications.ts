import { call } from "./bridge";

export type NotificationKind =
  | "wechat"
  | "feishu"
  | "wecom"
  | "dingtalk"
  | "slack"
  | "telegram"
  | "qq"
  | "qq-onebot"
  | "ntfy"
  | "webhook";
export interface NotificationChannel {
  id: string;
  name: string;
  kind: NotificationKind;
  enabled: boolean;
  config: Record<string, string>;
  configuredSecrets: string[];
}
export interface NotificationReceipt {
  channelId: string;
  name: string;
  status: "sent" | "error" | "unknown";
  detail?: string | null;
  at: number;
}
export interface ScheduleNotification {
  channelIds: string[];
  state: "pending" | "sending" | "sent" | "error" | "unknown";
  receipts?: NotificationReceipt[];
  detail?: string;
}
interface Field {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  optional?: boolean;
}
const webhook: Field = {
  key: "webhookUrl",
  label: "Webhook 地址",
  placeholder: "https://…",
  secret: true,
};
const token: Field = {
  key: "token",
  label: "访问令牌",
  secret: true,
  optional: true,
};
export const notificationProviders: {
  kind: NotificationKind;
  name: string;
  help: string;
  fields: Field[];
}[] = [
  {
    kind: "wechat",
    name: "微信 · ClawBot",
    help: "扫码连接个人微信。确认后，在微信 ClawBot 会话中发送一条消息完成接收绑定；客户端会在运行期间更新会话凭据。微信发送权限和会话有效期由平台决定，连接失效时请重新扫码。",
    fields: [],
  },
  {
    kind: "feishu",
    name: "飞书 / Lark",
    help: "在群设置中添加自定义机器人，复制 Webhook。启用签名校验时填写签名密钥；机器人设置了关键词时，请让任务名称包含关键词。",
    fields: [
      webhook,
      { key: "secret", label: "签名密钥", secret: true, optional: true },
    ],
  },
  {
    kind: "wecom",
    name: "企业微信",
    help: "在企业微信群中添加群机器人，复制 Webhook 地址。通知会发送到该群。",
    fields: [webhook],
  },
  {
    kind: "dingtalk",
    name: "钉钉",
    help: "在钉钉群中添加自定义机器人，复制 Webhook。选择加签安全设置时填写 SEC 开头的密钥；使用关键词时请在任务名称中包含关键词。",
    fields: [
      webhook,
      {
        key: "secret",
        label: "签名密钥",
        secret: true,
        optional: true,
        placeholder: "SEC…",
      },
    ],
  },
  {
    kind: "slack",
    name: "Slack",
    help: "在 Slack 应用中启用 Incoming Webhooks，选择接收频道并复制 Webhook URL。",
    fields: [webhook],
  },
  {
    kind: "telegram",
    name: "Telegram",
    help: "向 @BotFather 创建机器人并获取 Token。先向机器人发送 /start，群聊需先添加机器人；Chat ID 可通过 Bot API getUpdates 查询。论坛群话题可填写话题 ID。",
    fields: [
      {
        key: "token",
        label: "Bot Token",
        secret: true,
        placeholder: "123456:ABC…",
      },
      {
        key: "chatId",
        label: "Chat ID",
        placeholder: "123456789 / -100… / @channel",
      },
      { key: "threadId", label: "话题 ID", optional: true },
    ],
  },
  {
    kind: "qq",
    name: "QQ 官方机器人",
    help: "在 q.qq.com 创建机器人并获取 App ID / App Secret。保存后点击「识别接收对象」，再向机器人私聊发送消息或在群中 @机器人。主动消息受 QQ 的权限、审核、配额及接收关系限制；测试失败时可检查沙箱成员或改用 OneBot。",
    fields: [
      { key: "appId", label: "App ID" },
      { key: "appSecret", label: "App Secret", secret: true },
      {
        key: "targetId",
        label: "接收对象 OpenID",
        optional: true,
        placeholder: "自动识别，或手动填写 OpenID（不是 QQ 号）",
      },
    ],
  },
  {
    kind: "qq-onebot",
    name: "QQ · OneBot",
    help: "适用于已有 OneBot v11 HTTP 服务（如 NapCat）的 QQ 机器人。填写 HTTP 服务地址、访问令牌，以及接收 QQ 号或群号。",
    fields: [
      {
        key: "endpoint",
        label: "OneBot HTTP 地址",
        placeholder: "http://127.0.0.1:3000",
      },
      token,
      { key: "targetId", label: "QQ 号 / 群号" },
    ],
  },
  {
    kind: "ntfy",
    name: "ntfy",
    help: "在手机 ntfy 应用中订阅同一主题。填写 ntfy.sh 或自建服务的完整主题地址；服务开启认证时填写访问令牌。",
    fields: [
      {
        ...webhook,
        label: "主题地址",
        placeholder: "https://ntfy.sh/你的主题",
      },
      token,
    ],
  },
  {
    kind: "webhook",
    name: "自定义 Webhook",
    help: '向该地址发送 JSON POST：{"title":"…","text":"…","source":"lumo","kind":"schedule"}。服务返回 HTTP 2xx 即表示接收成功；可填写 Bearer 令牌。',
    fields: [webhook, token],
  },
];
export const notificationProvider = (kind: string) =>
  notificationProviders.find((p) => p.kind === kind);
export const listNotificationChannels = () =>
  call<NotificationChannel[]>("notification_channels");
export const saveNotificationChannel = (channel: NotificationChannel) =>
  call<NotificationChannel>("notification_channel_save", { channel });
export const deleteNotificationChannel = (id: string) =>
  call<void>("notification_channel_delete", { id });
export const testNotificationChannel = (channelId: string) =>
  call<void>("notification_test", { channelId });
