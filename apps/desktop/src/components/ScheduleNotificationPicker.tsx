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
  label = "接收通知",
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
            ? "任务结束后发送到所选渠道；发送失败时通过系统通知提醒。"
            : "默认使用客户端系统通知，也可以绑定下面的接收渠道。")}
      </p>
      {loading ? (
        <p role="status">正在加载通知渠道…</p>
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
                  {!channel.enabled ? " · 已停用" : ""}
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
                渠道已删除或不可用<small>{id}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      {!!value.length && (
        <Button type="button" className="text-button" onClick={() => onChange([])}>
          恢复系统通知
        </Button>
      )}
      <Button
        type="button"
        className="secondary"
        disabled={!!computerId}
        title={computerId ? `请在 ${computerName(computerId)} 管理通知渠道配置` : undefined}
        onClick={() => setManaging(true)}
      >
        管理通知渠道
      </Button>
      {computerId && (
        <p className="notification-help">
          仅使用 {computerName(computerId)} 的通知渠道，渠道配置由该电脑管理。
        </p>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {managing && (
        <Modal
          title="管理通知渠道"
          onClose={() => {
            setManaging(false);
            refresh();
          }}
        >
          <Suspense fallback={<p>正在加载…</p>}>
            <NotificationSettings compact onChange={refresh} />
          </Suspense>
        </Modal>
      )}
    </fieldset>
  );
}
