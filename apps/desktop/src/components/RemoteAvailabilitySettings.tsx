import { useEffect, useId, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ChevronDown } from "lucide-react";
import type { RemoteAvailability } from "@lumo/protocol/remote-types";
import { call, desktop, errorText } from "../lib/bridge";
import { MessageFeedback, Button, Input } from "@lumo/ui";
import "./RemoteAvailabilitySettings.less";

export function RemoteAvailabilitySettings() {
  const formId = useId();
  const [status, setStatus] = useState<RemoteAvailability>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mac, setMac] = useState("");
  const [broadcast, setBroadcast] = useState("255.255.255.255");
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    const subscription = listen<RemoteAvailability>("remote-availability", (e) => {
      if (active) setStatus(e.payload);
    });
    void call<RemoteAvailability>("remote_availability_status")
      .then((value) => {
        if (active) {
          setStatus(value);
          setMac(value.settings.wakeMac);
          setBroadcast(value.settings.wakeBroadcast);
        }
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
      void subscription.then((stop) => stop());
    };
  }, []);
  async function save(patch: Partial<RemoteAvailability["settings"]>) {
    if (!status) return;
    setBusy(true);
    setError("");
    try {
      setStatus(
        await call("remote_availability_update", {
          settings: { ...status.settings, ...patch },
        }),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const toggles = [
    ["onPower", "接电时保持远程可用", "拔电后恢复系统睡眠策略。"],
    ["duringTasks", "执行任务时防止自动睡眠", "低电量、合盖和手动睡眠仍受系统限制。"],
    ["launchAtLogin", "登录后自动启动 Lumo", "启动后沿用已保存的远程接入开关。"],
    ["wakeBridge", "允许手机唤醒同一局域网内的其他电脑", ""],
  ] as const;
  return (
    <div className="remote-availability-settings">
      {toggles.map(([key, label, description]) => (
        <article className="setting-row" key={key}>
          <div>
            <strong>{label}</strong>
            {description && <p>{description}</p>}
          </div>
          <Button
            className={`toggle ${status?.settings[key] ? "on" : ""}`}
            aria-label={label}
            aria-pressed={!!status?.settings[key]}
            disabled={busy || !status || !status.supported}
            onClick={() => void save({ [key]: !status?.settings[key] })}
          >
            <span />
          </Button>
        </article>
      ))}
      <details className="remote-wake-settings remote-disclosure">
        <summary>
          睡眠唤醒设置
          <ChevronDown className="remote-disclosure-chevron" size={14} aria-hidden="true" />
        </summary>
        <form
          className="remote-wake-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && status?.supported)
              void save({ wakeMac: mac.trim(), wakeBroadcast: broadcast.trim() });
          }}
        >
          <p className="remote-wake-hint" id={`${formId}-hint`}>
            需要支持网络唤醒的网卡，以及同一局域网内在线的唤醒桥。
          </p>
          <div className="remote-wake-field">
            <label htmlFor={`${formId}-mac`}>网卡 MAC 地址</label>
            <Input
              id={`${formId}-mac`}
              aria-label="唤醒网卡地址"
              aria-describedby={`${formId}-hint`}
              value={mac}
              placeholder="00:11:22:33:44:55"
              spellCheck={false}
              autoCapitalize="none"
              disabled={!status?.supported}
              onChange={(e) => setMac(e.target.value)}
            />
          </div>
          <div className="remote-wake-field">
            <label htmlFor={`${formId}-broadcast`}>局域网广播地址</label>
            <Input
              id={`${formId}-broadcast`}
              aria-label="唤醒广播地址"
              value={broadcast}
              spellCheck={false}
              disabled={!status?.supported}
              onChange={(e) => setBroadcast(e.target.value)}
            />
          </div>
          <div className="remote-wake-actions">
            <Button
              type="submit"
              className="secondary"
              disabled={busy || !status?.supported}
              aria-busy={busy}
            >
              保存唤醒地址
            </Button>
          </div>
        </form>
      </details>
      {!desktop && <p className="muted">请在桌面应用中设置。</p>}
      <p className="muted">关闭窗口继续运行；退出 Lumo 或注销会断开连接。</p>
      {!!(error || status?.error) && <MessageFeedback>{error || status?.error}</MessageFeedback>}
    </div>
  );
}
