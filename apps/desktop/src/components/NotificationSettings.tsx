import { useEffect, useState, useRef } from "react";
import {
  Bell,
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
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
import "./NotificationSettings.css";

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
    <section
      className={`notification-settings ${compact ? "notification-settings-compact" : ""}`}
    >
      <div className="settings-heading">
        <div>
          {!compact && <h1>消息通知</h1>}
          <p>
            配置通知渠道并绑定定时任务，也可以开启聊天任务控制，从已授权的客户端派发任务、查询状态和接收结果。未绑定通知渠道时默认使用系统通知。
          </p>
        </div>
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
          添加通知渠道
        </Button>
      </div>
      <div className="notification-system">
        <Bell size={20} />
        <div>
          <strong>系统通知</strong>
          <p>默认接收方式。请在系统设置中允许 Lumo 通知。</p>
        </div>
        <Button
          className="secondary"
          disabled={!!pending}
          onClick={() =>
            void perform("system", async () => {
              await testNotificationChannel("system");
              setSuccess(
                "系统测试通知已提交，请检查通知中心。若未显示，请检查系统通知权限和专注模式。",
              );
            })
          }
        >
          {pending === "system" ? (
            <Loader2 size={14} className="spin" />
          ) : (
            <Send size={14} />
          )}
          测试系统通知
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
          正在加载通知渠道…
        </p>
      ) : channels.length === 0 ? (
        <div className="notification-empty">
          <Bell size={24} />
          <strong>添加你的第一个通知渠道</strong>
          <p>
            支持微信、飞书、企微、钉钉、Slack、Telegram、QQ、ntfy 和自定义
            Webhook。
          </p>
        </div>
      ) : (
        <div className="notification-channels">
          {channels.map((channel) => (
            <article className="notification-channel" key={channel.id}>
              <div className="notification-channel-info">
                <strong>{channel.name}</strong>
                <span>
                  {notificationProvider(channel.kind)?.name || channel.kind} ·{" "}
                  {channel.enabled ? "已启用" : "已停用"}
                  {channel.config.controlEnabled === "true" ? " · 任务控制已开启" : ""}
                  {channel.kind === "qq" && !channel.config.targetId
                    ? " · 待识别接收对象"
                    : ""}
                  {channel.kind === "wechat"
                    ? channel.config.connectionError
                      ? " · 登录已失效"
                      : channel.configuredSecrets.includes("contextToken")
                        ? " · 接收已绑定"
                        : channel.configuredSecrets.includes("token")
                          ? " · 等待微信消息绑定"
                          : " · 待扫码连接"
                    : ""}
                </span>
              </div>
              <div className="notification-channel-actions">
                <Button
                  className="secondary"
                  disabled={!!pending || !channel.enabled}
                  onClick={() =>
                    void perform(channel.id, async () => {
                      await testNotificationChannel(channel.id);
                      setSuccess(
                        `「${channel.name}」测试消息发送成功，请在接收端确认。`,
                      );
                    })
                  }
                >
                  {pending === channel.id ? (
                    <Loader2 size={14} className="spin" />
                  ) : (
                    <Send size={14} />
                  )}
                  测试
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
                  {channel.enabled ? "停用" : "启用"}
                </Button>
                <Button
                  className="icon-button"
                  title={`编辑通知渠道 ${channel.name}`}
                  onClick={() => setEditing(channel)}
                >
                  <Pencil size={15} />
                </Button>
                <Button
                  className="icon-button"
                  title={`删除通知渠道 ${channel.name}`}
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
      <p className="notification-footnote">
        通知包含任务结果摘要和交付文件名，完整结果可在 Lumo
        查看。凭据仅保存在本机；定时任务会在客户端运行且电脑唤醒时触发。
      </p>
      {editing && (
        <ChannelForm
          channel={editing}
          existing={channels.some((c) => c.id === editing.id)}
          onPersisted={refresh}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await refresh();
            setEditing(null);
            setSuccess("通知渠道已保存，可发送测试消息或绑定到定时任务。");
          }}
        />
      )}
      {deleting && (
        <Modal
          title="删除通知渠道"
          onClose={() => {
            if (!pending) setDeleting(null);
          }}
        >
          <p>
            删除「{deleting.name}
            」及本机保存的凭据。已绑定此渠道的任务会显示发送失败，并通过系统通知提醒；请重新选择接收渠道。
          </p>
          <div className="form-actions">
            <Button
              className="secondary"
              disabled={!!pending}
              onClick={() => setDeleting(null)}
            >
              取消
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
              删除渠道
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
              "微信已连接。请在微信 ClawBot 中发送一条消息，完成通知接收绑定。",
            );
            await persisted.current();
            return;
          }
          if (status.status === "expired") {
            setQr(null);
            setResult("二维码已过期，请重新点击扫码连接。");
            return;
          }
          setResult(
            status.status === "scaned"
              ? "已扫码，请在手机微信确认连接。"
              : "等待微信扫码…",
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
            (current.configuredSecrets.includes("contextToken") ||
              current.config.connectionError)
          ) {
            setValue(current);
            setResult(
              current.config.connectionError ||
                "微信接收对象已绑定，可以发送测试通知并绑定到定时任务。",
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
  }, [
    value.kind,
    value.id,
    hasWechatToken,
    hasWechatContext,
    value.config.connectionError,
  ]);
  const provider = notificationProvider(value.kind)!;
  const patchConfig = (key: string, data: string) =>
    setValue((v) => ({ ...v, config: { ...v.config, [key]: data } }));
  return (
    <Modal
      title={existing ? "编辑通知渠道" : "添加通知渠道"}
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
          通知平台
          <Select
            label="通知平台"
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
          渠道名称
          <Input
            aria-label="渠道名称"
            required
            maxLength={80}
            placeholder={`例如：${provider.name} · 工作提醒`}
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
                {field.optional ? "（可选）" : ""}
                <Input
                  aria-label={field.label}
                  type={field.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  required={!field.optional && !saved}
                  disabled={pending || clear.includes(field.key)}
                  value={value.config[field.key] || ""}
                  placeholder={
                    saved ? "已保存，留空保留；填写可替换" : field.placeholder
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
                        e.target.checked
                          ? [...v, field.key]
                          : v.filter((k) => k !== field.key),
                      )
                    }
                  />
                  清除已保存的{field.label}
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
                  ? "已连接并绑定接收对象。"
                  : hasWechatToken
                    ? "已连接，等待你在微信 ClawBot 中发送一条消息。"
                    : "使用手机微信扫一扫，然后确认连接。")}
            </p>
            <Button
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
                  setResult("等待微信扫码…");
                } catch (error) {
                  setError(errorText(error));
                } finally {
                  setPending(false);
                }
              }}
            >
              {pending ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <Bell size={14} />
              )}
              微信扫码连接
            </Button>
            {qr && (
              <img
                className="notification-wechat-qr"
                src={qr.image}
                alt="微信连接二维码"
              />
            )}
          </div>
        )}
        {(value.kind === "qq" || value.kind === "qq-onebot") && (
          <label>
            接收对象类型
            <Select
              label="QQ 接收对象类型"
              value={value.config.targetType || "user"}
              disabled={pending}
              options={[
                { value: "user", label: "私聊" },
                { value: "group", label: "群聊" },
                ...(value.kind === "qq"
                  ? [{ value: "channel", label: "QQ 频道" }]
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
                onChange={(e) =>
                  patchConfig("sandbox", String(e.target.checked))
                }
              />
              使用 QQ 沙箱环境
            </label>
            <div className="notification-qq-discovery">
              <p>
                点击识别后，在 60 秒内向机器人发送私聊消息，或在目标群内
                @机器人。识别会保存当前配置和接收对象。
              </p>
              <Button
                type="button"
                className="secondary"
                disabled={pending || !value.name.trim()}
                onClick={async () => {
                  setPending(true);
                  setError("");
                  setResult("正在等待 QQ 消息，请现在向机器人发一条消息…");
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
                    const updated = await call<NotificationChannel>(
                      "notification_qq_recipient",
                      { channelId: saved.id },
                    );
                    setValue(updated);
                    await persisted.current();
                    setResult(
                      "接收对象已识别并保存。现在可以保存并发送测试通知。",
                    );
                  } catch (e) {
                    setResult("");
                    setError(errorText(e));
                  } finally {
                    setPending(false);
                  }
                }}
              >
                {pending ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Bell size={14} />
                )}
                识别接收对象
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
          <Button
            type="button"
            className="secondary"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button type="submit" className="primary" disabled={pending}>
            {pending ? "正在处理…" : "保存渠道"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
