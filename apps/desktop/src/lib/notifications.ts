import { t } from "./i18n";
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
  get label() {
    return t("Webhook 地址", "Webhook URL");
  },
  placeholder: "https://…",
  secret: true,
};
const token: Field = {
  key: "token",
  get label() {
    return t("访问令牌", "Access token");
  },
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
    get name() {
      return t("微信 · ClawBot", "WeChat · ClawBot");
    },
    get help() {
      return t(
        "扫码连接个人微信。确认后，在微信 ClawBot 会话中发送一条消息完成接收绑定；客户端会在运行期间更新会话凭据。微信发送权限和会话有效期由平台决定，连接失效时请重新扫码。",
        "Scan the code to connect your personal WeChat account. After confirming, send a message in the WeChat ClawBot chat to finish setup. Lumo renews credentials while it runs. WeChat controls sending permissions and session expiry. Scan again if the connection expires.",
      );
    },
    fields: [],
  },
  {
    kind: "feishu",
    get name() {
      return t("飞书 / Lark", "Feishu / Lark");
    },
    get help() {
      return t(
        "在群设置中添加自定义机器人，复制 Webhook。启用签名校验时填写签名密钥；机器人设置了关键词时，请让任务名称包含关键词。",
        "Add a custom bot in the group settings and copy its webhook URL. Enter the signing secret if signature verification is enabled. If the bot requires keywords, include them in the task name.",
      );
    },
    fields: [
      webhook,
      {
        key: "secret",
        get label() {
          return t("签名密钥", "Signing secret");
        },
        secret: true,
        optional: true,
      },
    ],
  },
  {
    kind: "wecom",
    get name() {
      return t("企业微信", "WeCom");
    },
    get help() {
      return t(
        "在企业微信群中添加群机器人，复制 Webhook 地址。通知会发送到该群。",
        "Add a group bot in WeCom and copy its webhook URL. Notifications go to that group.",
      );
    },
    fields: [webhook],
  },
  {
    kind: "dingtalk",
    get name() {
      return t("钉钉", "DingTalk");
    },
    get help() {
      return t(
        "在钉钉群中添加自定义机器人，复制 Webhook。选择加签安全设置时填写 SEC 开头的密钥；使用关键词时请在任务名称中包含关键词。",
        "Add a custom bot in the DingTalk group and copy its webhook URL. If signing is enabled, enter the secret starting with SEC. If the bot requires keywords, include them in the task name.",
      );
    },
    fields: [
      webhook,
      {
        key: "secret",
        get label() {
          return t("签名密钥", "Signing secret");
        },
        secret: true,
        optional: true,
        placeholder: "SEC…",
      },
    ],
  },
  {
    kind: "slack",
    name: "Slack",
    get help() {
      return t(
        "在 Slack 应用中启用 Incoming Webhooks，选择接收频道并复制 Webhook URL。",
        "Enable Incoming Webhooks in the Slack app, choose a destination channel, and copy its webhook URL.",
      );
    },
    fields: [webhook],
  },
  {
    kind: "telegram",
    name: "Telegram",
    get help() {
      return t(
        "向 @BotFather 创建机器人并获取 Token。先向机器人发送 /start，群聊需先添加机器人；Chat ID 可通过 Bot API getUpdates 查询。论坛群话题可填写话题 ID。",
        "Create a bot with @BotFather and get its token. Send /start to the bot, or add the bot to the destination group. Use the Bot API getUpdates method to find the chat ID. For a forum topic, you can also enter a topic ID.",
      );
    },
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
      {
        key: "threadId",
        get label() {
          return t("话题 ID", "Topic ID");
        },
        optional: true,
      },
    ],
  },
  {
    kind: "qq",
    get name() {
      return t("QQ 官方机器人", "Official QQ bot");
    },
    get help() {
      return t(
        "在 q.qq.com 创建机器人并获取 App ID / App Secret。保存后点击「识别接收对象」，再向机器人私聊发送消息或在群中 @机器人。主动消息受 QQ 的权限、审核、配额及接收关系限制；测试失败时可检查沙箱成员或改用 OneBot。",
        "Create a bot at q.qq.com to get its app ID and secret. Save it, click Identify recipient, then send the bot a direct message or mention it in a group. QQ limits proactive messages by permissions, review, quota, and recipient relationship. If a test fails, check sandbox membership or use OneBot.",
      );
    },
    fields: [
      { key: "appId", label: "App ID" },
      { key: "appSecret", label: "App Secret", secret: true },
      {
        key: "targetId",
        get label() {
          return t("接收对象 OpenID", "Recipient OpenID");
        },
        optional: true,
        get placeholder() {
          return t(
            "自动识别，或手动填写 OpenID（不是 QQ 号）",
            "Detect automatically or enter the OpenID",
          );
        },
      },
    ],
  },
  {
    kind: "qq-onebot",
    name: "QQ · OneBot",
    get help() {
      return t(
        "适用于已有 OneBot v11 HTTP 服务（如 NapCat）的 QQ 机器人。填写 HTTP 服务地址、访问令牌，以及接收 QQ 号或群号。",
        "For a QQ bot with an existing OneBot v11 HTTP service such as NapCat. Enter the service URL, access token, and recipient QQ number or group number.",
      );
    },
    fields: [
      {
        key: "endpoint",
        get label() {
          return t("OneBot HTTP 地址", "OneBot HTTP URL");
        },
        placeholder: "http://127.0.0.1:3000",
      },
      token,
      {
        key: "targetId",
        get label() {
          return t("QQ 号 / 群号", "QQ or group number");
        },
      },
    ],
  },
  {
    kind: "ntfy",
    name: "ntfy",
    get help() {
      return t(
        "在手机 ntfy 应用中订阅同一主题。填写 ntfy.sh 或自建服务的完整主题地址；服务开启认证时填写访问令牌。",
        "Subscribe to the same topic in the ntfy mobile app. Enter the full topic URL on ntfy.sh or your own server, plus an access token if authentication is required.",
      );
    },
    fields: [
      {
        ...webhook,
        get label() {
          return t("主题地址", "Topic URL");
        },
        get placeholder() {
          return t("https://ntfy.sh/你的主题", "https://ntfy.sh/your-topic");
        },
      },
      token,
    ],
  },
  {
    kind: "webhook",
    get name() {
      return t("自定义 Webhook", "Custom webhook");
    },
    get help() {
      return t(
        '向该地址发送 JSON POST：{"title":"…","text":"…","source":"lumo","kind":"schedule"}。服务返回 HTTP 2xx 即表示接收成功；可填写 Bearer 令牌。',
        'Lumo sends a JSON POST with {"title":"…","text":"…","source":"lumo","kind":"schedule"}. A 2xx response confirms receipt. A bearer token is optional.',
      );
    },
    fields: [webhook, token],
  },
];
export const notificationProvider = (kind: string) =>
  notificationProviders.find((p) => p.kind === kind);
export const listNotificationChannels = () => call<NotificationChannel[]>("notification_channels");
export const saveNotificationChannel = (channel: NotificationChannel) =>
  call<NotificationChannel>("notification_channel_save", { channel });
export const deleteNotificationChannel = (id: string) =>
  call<void>("notification_channel_delete", { id });
export const testNotificationChannel = (channelId: string) =>
  call<void>("notification_test", { channelId });
