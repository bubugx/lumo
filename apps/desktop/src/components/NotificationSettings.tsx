import { t as translate } from "../lib/i18n";
import { useEffect, useState, useRef } from "react";
import { Bell, CheckCircle2, Loader2, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { Button, Input, MessageFeedback } from "@lumo/ui";
import { call, errorText, uid } from "../lib/bridge";
import {
  deleteNotificationChannel,
  listNotificationChannels,
  notificationProvider,
  notificationProviders,
  saveNotificationChannel,
  testNotificationChannel,
  type NotificationChannel,
  type NotificationKind,
} from "../lib/notifications";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { ChannelControlSettings } from "./ChannelControlSettings";
import "./NotificationSettings.less";

export function NotificationSettings({
  compact = false,
  onChange,
}: {
  compact?: boolean;
  onChange?: () => void;
}) {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [editing, setEditing] = useState<NotificationChannel | null>(null);
  const [deleting, setDeleting] = useState<NotificationChannel | null>(null);
  useEffect(() => {
    let active = true;
    listNotificationChannels()
      .then((items) => {
        if (active) setChannels(items);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const perform = async (id: string, action: () => Promise<void>) => {
    setPending(id);
    setError("");
    setSuccess("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending("");
    }
  };
  const refresh = async () => {
    setChannels(await listNotificationChannels());
    onChange?.();
  };
  return (
    <section className={`notification-settings ${compact ? "notification-settings-compact" : ""}`}>
      <div className="settings-heading">
        <div>{!compact && <h1>{translate("消息通知", "Notifications")}</h1>}</div>
        <Button
          className="primary"
          onClick={() =>
            setEditing({
              id: uid(),
              name: "",
              kind: "feishu",
              enabled: true,
              config: {},
              configuredSecrets: [],
            })
          }
        >
          <Plus size={15} />
          {translate("添加通知渠道", "NotificationSettings Add notification channel")}
        </Button>
      </div>
      <div className="notification-system">
        <Bell size={20} />
        <div>
          <strong>{translate("系统通知", "System notifications")}</strong>
          <p>
            {translate(
              "默认接收方式，需在系统设置中允许通知。",
              "Notifications are delivered here by default. Allow notifications in System Settings.",
            )}
          </p>
        </div>
        <Button
          loading={pending === "system"}
          className="secondary"
          disabled={!!pending}
          onClick={() =>
            void perform("system", async () => {
              await testNotificationChannel("system");
              setSuccess(
                translate(
                  "系统测试通知已提交，请检查通知中心。若未显示，请检查系统通知权限和专注模式。",
                  "Test notification sent. Check Notification Center. If it doesn’t appear, check system notification permissions and Focus settings.",
                ),
              );
            })
          }
        >
          <Send size={14} />
          {translate("测试系统通知", "Notification Settings · Testing System Notifications")}
        </Button>
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {success && (
        <p className="notification-success" role="status">
          <CheckCircle2 size={15} />
          {success}
        </p>
      )}
      {loading ? (
        <p role="status">
          <Loader2 className="spin" size={16} />
          {translate("正在加载通知渠道…", "Notification Settings · Loading Notification Channels…")}
        </p>
      ) : channels.length === 0 ? (
        <div className="notification-empty">
          <Bell size={24} />
          <strong>{translate("暂无通知渠道", "No notification channels")}</strong>
        </div>
      ) : (
        <div className="notification-channels">
          {channels.map((channel) => (
            <article className="notification-channel" key={channel.id}>
              <div className="notification-channel-info">
                <strong>{channel.name}</strong>
                <span>
                  {notificationProvider(channel.kind)?.name || channel.kind} ·{" "}
                  {channel.enabled
                    ? translate("已启用", "Enabled")
                    : translate("已停用", "Disabled")}
                  {channel.config.controlEnabled === "true"
                    ? translate(" · 任务控制已开启", " Notification Settings · Task Control is Enabled")
                    : ""}
                  {channel.kind === "qq" && !channel.config.targetId
                    ? translate(" · 待识别接收对象", " Notification Settings · Recognize Recipients to Identify")
                    : ""}
                  {channel.kind === "wechat"
                    ? channel.config.connectionError
                      ? translate(" · 登录已失效", " · Login has expired")
                      : channel.configuredSecrets.includes("contextToken")
                        ? translate(" · 接收已绑定", " · Bound and ready to receive")
                        : channel.configuredSecrets.includes("token")
                          ? translate(
                              " · 等待微信消息绑定",
                              " · Waiting for WeChat message binding",
                            )
                          : translate(" · 待扫码连接", " · Waiting for QR code scan connection")
                    : ""}
                </span>
              </div>
              <div className="notification-channel-actions">
                <Button
                  loading={pending === channel.id}
                  className="secondary"
                  disabled={!!pending || !channel.enabled}
                  onClick={() =>
                    void perform(channel.id, async () => {
                      await testNotificationChannel(channel.id);
                      setSuccess(
                        translate(
                          "「{0}」测试消息发送成功，请在接收端确认。",
                          "Test message sent to “{0}”. Check the receiving account.",
                          channel.name,
                        ),
                      );
                    })
                  }
                >
                  <Send size={14} />
                  {translate("测试", "Test")}
                </Button>
                <Button
                  className="text-button"
                  disabled={!!pending}
                  onClick={() =>
                    void perform(channel.id, async () => {
                      await saveNotificationChannel({
                        ...channel,
                        enabled: !channel.enabled,
                      });
                      await refresh();
                    })
                  }
                >
                  {channel.enabled ? translate("停用", "Disable") : translate("启用", "Enable")}
                </Button>
                <Button
                  className="icon-button"
                  title={translate(
                    "编辑通知渠道 {0}",
                    "Edit notification channel {0}",
                    channel.name,
                  )}
                  onClick={() => setEditing(channel)}
                >
                  <Pencil size={15} />
                </Button>
                <Button
                  className="icon-button"
                  title={translate(
                    "删除通知渠道 {0}",
                    "Delete notification channel {0}",
                    channel.name,
                  )}
                  disabled={!!pending}
                  onClick={() => setDeleting(channel)}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
      <details className="settings-help">
        <summary>
          {translate("通知内容与运行条件", "Notification contents and run requirements")}
        </summary>
        <p>
          {translate(
            "通知包含任务摘要与文件名，凭据保存在本机。定时任务需要 Lumo 运行且电脑唤醒。",
            "Notifications include task summaries and filenames. Credentials are stored on this computer. Scheduled tasks require Lumo to be running and the computer to be awake.",
          )}
        </p>
      </details>
      {editing && (
        <ChannelForm
          channel={editing}
          existing={channels.some((c) => c.id === editing.id)}
          onPersisted={refresh}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await refresh();
            setEditing(null);
            setSuccess(
              translate(
                "通知渠道已保存，可发送测试消息或绑定到定时任务。",
                "Notification channels have been saved; you can send test messages or bind them to scheduled tasks.",
              ),
            );
          }}
        />
      )}
      {deleting && (
        <Modal
          title={translate("删除通知渠道", "Delete notification channel")}
          onClose={() => {
            if (!pending) setDeleting(null);
          }}
        >
          <p>
            {translate("删除「", "Delete ")}
            {deleting.name}
            {translate(
              "」及本机保存的凭据。已绑定此渠道的任务会显示发送失败，并通过系统通知提醒；请重新选择接收渠道。",
              "Save credentials stored on this machine. Tasks bound to this channel will show failure and be notified through the system; please choose a receiving channel.",
            )}
          </p>
          <div className="form-actions">
            <Button className="secondary" disabled={!!pending} onClick={() => setDeleting(null)}>
              {translate("取消", "Cancel")}
            </Button>
            <Button
              className="primary"
              disabled={!!pending}
              onClick={() =>
                void perform(deleting.id, async () => {
                  await deleteNotificationChannel(deleting.id);
                  await refresh();
                  setDeleting(null);
                })
              }
            >
              {translate("删除渠道", "Remove Channel")}
            </Button>
          </div>
          {error && <MessageFeedback>{error}</MessageFeedback>}
        </Modal>
      )}
    </section>
  );
}
function ChannelForm({
  channel,
  existing,
  onClose,
  onSaved,
  onPersisted,
}: {
  channel: NotificationChannel;
  existing: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onPersisted: () => Promise<void>;
}) {
  const [value, setValue] = useState<NotificationChannel>(() => ({
    ...channel,
    config: {
      ...channel.config,
      targetType: channel.config.targetType || "user",
    },
  }));
  const [clear, setClear] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [qr, setQr] = useState<{ loginId: string; image: string } | null>(null);
  const persisted = useRef(onPersisted);
  persisted.current = onPersisted;
  const hasWechatToken = value.configuredSecrets.includes("token");
  const hasWechatContext = value.configuredSecrets.includes("contextToken");
  useEffect(() => {
    if (!qr || value.kind !== "wechat") return;
    let active = true;
    const poll = async () => {
      try {
        while (active) {
          const status = await call<{
            status: string;
            channel?: NotificationChannel;
          }>("notification_wechat_login_poll", {
            channelId: value.id,
            loginId: qr.loginId,
          });
          if (!active) return;
          if (status.status === "confirmed" && status.channel) {
            setValue(status.channel);
            setQr(null);
            setResult(
              translate(
                "微信已连接。请在微信 ClawBot 中发送一条消息，完成通知接收绑定。",
                "WeChat connected. Send a message in WeChat ClawBot to finish setting up notification delivery.",
              ),
            );
            await persisted.current();
            return;
          }
          if (status.status === "expired") {
            setQr(null);
            setResult(
              translate(
                "二维码已过期，请重新点击扫码连接。",
                "NotificationSettings QR code has expired, please scan again.",
              ),
            );
            return;
          }
          setResult(
            status.status === "scaned"
              ? translate(
                  "已扫码，请在手机微信确认连接。",
                  "QR code scanned. Confirm the connection in WeChat on your phone.",
                )
              : translate("等待微信扫码…", "Waiting for you to scan with WeChat…"),
          );
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      } catch (error) {
        if (active) {
          setError(errorText(error));
          setQr(null);
        }
      }
    };
    void poll();
    return () => {
      active = false;
    };
  }, [qr?.loginId, value.kind, value.id]);
  useEffect(() => {
    if (
      value.kind !== "wechat" ||
      !hasWechatToken ||
      hasWechatContext ||
      value.config.connectionError
    )
      return;
    let active = true;
    const timer = setInterval(() => {
      void listNotificationChannels()
        .then((channels) => {
          const current = channels.find((c) => c.id === value.id);
          if (
            active &&
            current &&
            (current.configuredSecrets.includes("contextToken") || current.config.connectionError)
          ) {
            setValue(current);
            setResult(
              current.config.connectionError ||
                translate(
                  "微信接收对象已绑定，可以发送测试通知并绑定到定时任务。",
                  "WeChat notification recipients have been bound; you can send test notifications and bind them to scheduled tasks.",
                ),
            );
            void persisted.current().catch((error) => {
              if (active) setError(errorText(error));
            });
          }
        })
        .catch((error) => {
          if (active) setError(errorText(error));
        });
    }, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [value.kind, value.id, hasWechatToken, hasWechatContext, value.config.connectionError]);
  const provider = notificationProvider(value.kind)!;
  const patchConfig = (key: string, data: string) =>
    setValue((v) => ({ ...v, config: { ...v.config, [key]: data } }));
  return (
    <Modal
      title={
        existing
          ? translate("编辑通知渠道", "Edit notification channel")
          : translate("添加通知渠道", "NotificationSettings Add notification channel")
      }
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <form
        className="form-stack notification-channel-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pending) return;
          setPending(true);
          setError("");
          try {
            await saveNotificationChannel({
              ...value,
              config: { ...value.config, clearSecrets: clear.join(",") },
            });
            await onSaved();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setPending(false);
          }
        }}
      >
        <label>
          {translate("通知平台", "Notification of platform")}
          <Select
            label={translate("通知平台", "Notification of platform")}
            value={value.kind}
            disabled={existing || pending}
            options={notificationProviders.map((p) => ({
              value: p.kind,
              label: p.name,
            }))}
            onValueChange={(kind) => {
              setValue((v) => ({
                ...v,
                kind: kind as NotificationKind,
                config: { targetType: "user" },
                configuredSecrets: [],
              }));
              setClear([]);
            }}
          />
        </label>
        <p className="notification-help">{provider.help}</p>
        <label>
          {translate("渠道名称", "Channel Name")}
          <Input
            aria-label={translate("渠道名称", "Channel Name")}
            required
            maxLength={80}
            placeholder={translate(
              "例如：{0} · 工作提醒",
              "NotificationSettings For example: {0} · Work reminders",
              provider.name,
            )}
            value={value.name}
            disabled={pending}
            onChange={(e) => setValue((v) => ({ ...v, name: e.target.value }))}
          />
        </label>
        {provider.fields.map((field) => {
          const saved = value.configuredSecrets.includes(field.key);
          return (
            <div key={field.key} className="notification-config-field">
              <label>
                {field.label}
                {field.optional ? translate("（可选）", "(optional)") : ""}
                <Input
                  aria-label={field.label}
                  type={field.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  required={!field.optional && !saved}
                  disabled={pending || clear.includes(field.key)}
                  value={value.config[field.key] || ""}
                  placeholder={
                    saved
                      ? translate(
                          "已保存，留空保留；填写可替换",
                          "NotificationSettings Saved, leave blank to retain; fill to replace.",
                        )
                      : field.placeholder
                  }
                  onChange={(e) => patchConfig(field.key, e.target.value)}
                />
              </label>
              {saved && field.optional && (
                <label className="notification-checkbox">
                  <input
                    type="checkbox"
                    checked={clear.includes(field.key)}
                    disabled={pending}
                    onChange={(e) =>
                      setClear((v) =>
                        e.target.checked ? [...v, field.key] : v.filter((k) => k !== field.key),
                      )
                    }
                  />
                  {translate("清除已保存的", "Clear saved ")}
                  {field.label}
                </label>
              )}
            </div>
          );
        })}
        {value.kind === "wechat" && (
          <div className="notification-wechat-connect">
            <p className="notification-help">
              {value.config.connectionError ||
                (hasWechatContext
                  ? translate(
                      "已连接并绑定接收对象。",
                      "Connected and bound receiving object",
                    )
                  : hasWechatToken
                    ? translate(
                        "已连接，等待你在微信 ClawBot 中发送一条消息。",
                        "Connected. Send a message in WeChat ClawBot to continue.",
                      )
                    : translate(
                        "使用手机微信扫一扫，然后确认连接。",
                        "Scan the QR code in WeChat on your phone and confirm the connection.",
                      ))}
            </p>
            <Button
              loading={pending}
              type="button"
              className="secondary"
              disabled={pending || !value.name.trim()}
              onClick={async () => {
                setPending(true);
                setError("");
                setQr(null);
                setResult("");
                try {
                  const saved = await saveNotificationChannel({
                    ...value,
                    config: { ...value.config, clearSecrets: clear.join(",") },
                  });
                  setValue(saved);
                  setClear([]);
                  await persisted.current();
                  const login = await call<{
                    loginId: string;
                    qrContent: string;
                  }>("notification_wechat_login_start", {
                    channelId: saved.id,
                  });
                  const { default: QRCode } = await import("qrcode");
                  const image = await QRCode.toDataURL(login.qrContent, {
                    width: 232,
                    margin: 2,
                    errorCorrectionLevel: "M",
                  });
                  setQr({ loginId: login.loginId, image });
                  setResult(translate("等待微信扫码…", "Waiting for you to scan with WeChat…"));
                } catch (error) {
                  setError(errorText(error));
                } finally {
                  setPending(false);
                }
              }}
            >
              <Bell size={14} />
              {translate("微信扫码连接", "Connect WeChat with a QR code")}
            </Button>
            {qr && (
              <img
                className="notification-wechat-qr"
                src={qr.image}
                alt={translate("微信连接二维码", "WeChat QR code for connection")}
              />
            )}
          </div>
        )}
        {(value.kind === "qq" || value.kind === "qq-onebot") && (
          <label>
            {translate("接收对象类型", "Types of receiving object")}
            <Select
              label={translate("QQ 接收对象类型", "Types of receiving object for QQ")}
              value={value.config.targetType || "user"}
              disabled={pending}
              options={[
                { value: "user", label: translate("私聊", "Private conversation.") },
                { value: "group", label: translate("群聊", "Group chat.") },
                ...(value.kind === "qq"
                  ? [{ value: "channel", label: translate("QQ 频道", "QQQ Channel") }]
                  : []),
              ]}
              onValueChange={(type) => patchConfig("targetType", type)}
            />
          </label>
        )}
        {value.kind === "qq" && (
          <>
            <label className="notification-checkbox">
              <input
                type="checkbox"
                checked={value.config.sandbox === "true"}
                disabled={pending}
                onChange={(e) => patchConfig("sandbox", String(e.target.checked))}
              />
              {translate("使用 QQ 沙箱环境", "Use QQ sandbox environment")}
            </label>
            <div className="notification-qq-discovery">
              <p>
                {translate(
                  "点击识别后，在 60 秒内向机器人发送私聊消息，或在目标群内 @机器人。识别会保存当前配置和接收对象。",
                  "Click to send private chat messages to the robot within 60 seconds or @ the robot in the target group. The recognition will save the current configuration and the receiving object.",
                )}
              </p>
              <Button
                loading={pending}
                type="button"
                className="secondary"
                disabled={pending || !value.name.trim()}
                onClick={async () => {
                  setPending(true);
                  setError("");
                  setResult(
                    translate(
                      "正在等待 QQ 消息，请现在向机器人发一条消息…",
                      "Waiting for QQ messages; now send a message to the robot.",
                    ),
                  );
                  try {
                    const saved = await saveNotificationChannel({
                      ...value,
                      config: {
                        ...value.config,
                        clearSecrets: clear.join(","),
                      },
                    });
                    setValue(saved);
                    setClear([]);
                    await persisted.current();
                    const updated = await call<NotificationChannel>("notification_qq_recipient", {
                      channelId: saved.id,
                    });
                    setValue(updated);
                    await persisted.current();
                    setResult(
                      translate(
                        "接收对象已识别并保存。现在可以保存并发送测试通知。",
                        "Notification recipients have been identified and saved. Now you can save and send test notifications.",
                      ),
                    );
                  } catch (e) {
                    setResult("");
                    setError(errorText(e));
                  } finally {
                    setPending(false);
                  }
                }}
              >
                <Bell size={14} />
                {translate("识别接收对象", "Identify receiving object")}
              </Button>
            </div>
          </>
        )}
        <ChannelControlSettings value={value} disabled={pending} patch={patchConfig} />
        {result && (
          <p role="status" className="notification-help">
            {result}
          </p>
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="form-actions">
          <Button type="button" className="secondary" disabled={pending} onClick={onClose}>
            {translate("取消", "Cancel")}
          </Button>
          <Button type="submit" className="primary" loading={pending}>
            {pending
              ? translate("正在处理…", "Processing...")
              : translate("保存渠道", "Save Channels")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
