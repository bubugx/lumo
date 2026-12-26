import { t as translate } from "../lib/i18n";
import { useEffect, useState, lazy, Suspense } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { errorText } from "../lib/bridge";
import {
  listNotificationChannels,
  notificationProvider,
  type NotificationChannel,
} from "../lib/notifications";
import { Modal } from "./Modal";
import "./NotificationSettings.less";
import { computerName, computerRequest } from "../lib/computer-workspace";
const NotificationSettings = lazy(() =>
  import("./NotificationSettings").then((m) => ({
    default: m.NotificationSettings,
  })),
);
export function ScheduleNotificationPicker({
  value,
  onChange,
  disabled,
  computerId,
  label = translate("接收通知", "Receipt of notifications"),
  help,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  computerId?: string;
  label?: string;
  help?: string;
}) {
  const [channels, setChannels] = useState<
    Pick<NotificationChannel, "id" | "name" | "kind" | "enabled">[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [managing, setManaging] = useState(false);
  useEffect(() => {
    let active = true;
    const read = computerId
      ? computerRequest<Pick<NotificationChannel, "id" | "name" | "kind" | "enabled">[]>(
          computerId,
          "schedule_channels",
        )
      : listNotificationChannels();
    read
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
  }, [computerId]);
  const refresh = () => {
    void (
      computerId
        ? computerRequest<Pick<NotificationChannel, "id" | "name" | "kind" | "enabled">[]>(
            computerId,
            "schedule_channels",
          )
        : listNotificationChannels()
    )
      .then((items) => {
        setChannels(items);
        setError("");
      })
      .catch((e) => setError(errorText(e)));
  };
  const missing = value.filter((id) => !channels.some((c) => c.id === id));
  return (
    <fieldset className="schedule-notification-picker" disabled={disabled}>
      <legend>{label}</legend>
      <p className="notification-help">
        {help ||
          (value.length
            ? translate(
                "任务结束后发送到所选渠道；发送失败时通过系统通知提醒。",
                "After task completion, it will be sent to the selected channel; if sending fails, a system notification will remind you.",
              )
            : translate(
                "默认使用客户端系统通知，也可以绑定下面的接收渠道。",
                "Default uses client system notifications; you can also bind the following notification channels.",
              ))}
      </p>
      {loading ? (
        <p role="status">{translate("正在加载通知渠道…", "Notification Settings · Loading Notification Channels…")}</p>
      ) : (
        <div className="notification-picker-options">
          {channels.map((channel) => (
            <label className="notification-checkbox" key={channel.id}>
              <input
                type="checkbox"
                checked={value.includes(channel.id)}
                disabled={disabled || (!channel.enabled && !value.includes(channel.id))}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...value, channel.id]
                      : value.filter((id) => id !== channel.id),
                  )
                }
              />
              <span>
                {channel.name}
                <small>
                  {notificationProvider(channel.kind)?.name}
                  {!channel.enabled ? translate(" · 已停用", " · Disabled") : ""}
                </small>
              </span>
            </label>
          ))}
          {missing.map((id) => (
            <label className="notification-checkbox" key={id}>
              <input
                type="checkbox"
                checked
                onChange={() => onChange(value.filter((v) => v !== id))}
              />
              <span>
                {translate("渠道已删除或不可用", "Channel deleted or unavailable")}
                <small>{id}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      {!!value.length && (
        <Button type="button" className="text-button" onClick={() => onChange([])}>
          {translate("恢复系统通知", "Resuming system notifications")}
        </Button>
      )}
      <Button
        type="button"
        className="secondary"
        disabled={!!computerId}
        title={
          computerId
            ? translate(
                "请在 {0} 管理通知渠道配置",
                "Please configure the {0} management notification channel",
                computerName(computerId),
              )
            : undefined
        }
        onClick={() => setManaging(true)}
      >
        {translate("管理通知渠道", "Schedule Notification Picker · Manage Notification Channels")}
      </Button>
      {computerId && (
        <p className="notification-help">
          {translate("仅使用 ", "Use only ")}
          {computerName(computerId)}
          {translate(
            " 的通知渠道，渠道配置由该电脑管理。",
            " the channel of notification, the configuration of which is managed by the computer.",
          )}
        </p>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {managing && (
        <Modal
          title={translate("管理通知渠道", "Schedule Notification Picker · Manage Notification Channels")}
          onClose={() => {
            setManaging(false);
            refresh();
          }}
        >
          <Suspense fallback={<p>{translate("正在加载…", "Loading…")}</p>}>
            <NotificationSettings compact onChange={refresh} />
          </Suspense>
        </Modal>
      )}
    </fieldset>
  );
}
