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
        <div>{!compact && <h1>{translate("消息通知", "Organisation")}</h1>}</div>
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
          {translate("添加通知渠道", "Add Notification Channel")}
        </Button>
      </div>
      <div className="notification-system">
        <Bell size={20} />
        <div>
          <strong>{translate("系统通知", "System Notifications")}</strong>
          <p>
            {translate(
              "默认接收方式，需在系统设置中允许通知。",
              "By default, notification needs to be allowed in the system settings.",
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
                  "If not shown, check the system to notify permissions and focus mode.",
                ),
              );
            })
          }
        >
          <Send size={14} />
          {translate("测试系统通知", "Test system notifications")}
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
          {translate("正在加载通知渠道…", "Loading notification channel...")}
        </p>
      ) : channels.length === 0 ? (
        <div className="notification-empty">
          <Bell size={24} />
          <strong>{translate("暂无通知渠道", "No further channels for notification")}</strong>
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
                    ? translate(" · 任务控制已开启", " :: Mission control has been activated")
                    : ""}
                  {channel.kind === "qq" && !channel.config.targetId
                    ? translate(" · 待识别接收对象", " :: Subject to be identified")
                    : ""}
                  {channel.kind === "wechat"
                    ? channel.config.connectionError
                      ? translate(" · 登录已失效", " :: Login expired")
                      : channel.configuredSecrets.includes("contextToken")
                        ? translate(" · 接收已绑定", " :: Receiving is tied up")
                        : channel.configuredSecrets.includes("token")
                          ? translate(
                              " · 等待微信消息绑定",
                              " • Waiting for the message to be bound",
                            )
                          : translate(" · 待扫码连接", " • To-do code connection")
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
                    "Edit Notification Channel {0}",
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
                    "Delete Notification Channel {0}",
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
          {translate("通知内容与运行条件", "Content of notification and operating conditions")}
        </summary>
        <p>
          {translate(
            "通知包含任务摘要与文件名，凭据保存在本机。定时任务需要 Lumo 运行且电脑唤醒。",
            "The notification contains a summary of the task and a filename, which can be stored on this server. The scheduled task requires Lumo to run and the computer wakes up.",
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
                "The notification channel is saved to send test messages or bind them to a scheduled task.",
              ),
            );
          }}
        />
      )}
      {deleting && (
        <Modal
          title={translate("删除通知渠道", "Delete Notification Channel")}
          onClose={() => {
            if (!pending) setDeleting(null);
          }}
        >
          <p>
            {translate("删除「", "Delete ")}
            {deleting.name}
            {translate(
              "」及本机保存的凭据。已绑定此渠道的任务会显示发送失败，并通过系统通知提醒；请重新选择接收渠道。",
              ". Tasks that have been tied to this channel will show a failure to send and alert through the system; please re-select the receiving channel.",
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
                "The micromail is connected. Send a message in the micromail ClawBot to complete the notification acceptance binding.",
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
                "Two-dimensional code has expired. Please click again on the scan connection.",
              ),
            );
            return;
          }
          setResult(
            status.status === "scaned"
              ? translate(
                  "已扫码，请在手机微信确认连接。",
                  "Checked. Please confirm connection on your cell phone by micromail.",
                )
              : translate("等待微信扫码…", "Waiting for the micro-mail scan..."),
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
                  "Micromail recipients are bound to send a test notice and bind to the scheduled task.",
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
          ? translate("编辑通知渠道", "Edit Notification Channel")
          : translate("添加通知渠道", "Add Notification Channel")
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
              "For example: {0} Work Reminder",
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
                          "Saved, empty; fill-in replaceable",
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
                  {translate("清除已保存的", "Clear Saved ")}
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
                      "Connected and tied to the receiving object.",
                    )
                  : hasWechatToken
                    ? translate(
                        "已连接，等待你在微信 ClawBot 中发送一条消息。",
                        "Connected until you send a message in the micromail ClawBot.",
                      )
                    : translate(
                        "使用手机微信扫一扫，然后确认连接。",
                        "Use cell phone micromails to clean up and confirm connection.",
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
                  setResult(translate("等待微信扫码…", "Waiting for the micro-mail scan..."));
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
                alt={translate("微信连接二维码", "Micromail connection 2D code")}
              />
            )}
          </div>
        )}
        {(value.kind === "qq" || value.kind === "qq-onebot") && (
          <label>
            {translate("接收对象类型", "Recipient Object Type")}
            <Select
              label={translate("QQ 接收对象类型", "QQQ Recipient Object Type")}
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
              {translate("使用 QQ 沙箱环境", "Use QQ Sandbox Environment")}
            </label>
            <div className="notification-qq-discovery">
              <p>
                {translate(
                  "点击识别后，在 60 秒内向机器人发送私聊消息，或在目标群内 @机器人。识别会保存当前配置和接收对象。",
                  "Click to send a private chat message to the robot in 60 seconds, or within the target group @rotator. Identification saves the current configuration and receiving objects.",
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
                      "Waiting for QQ message, please send a message to the robot now...",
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
                        "Recipient objects are identified and saved. Test notifications can now be saved and sent.",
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
                {translate("识别接收对象", "Identification of receiving objects")}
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
