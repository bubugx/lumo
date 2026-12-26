import { t as translate } from "../lib/i18n";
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
    [
      "onPower",
      translate("接电时保持远程可用", "Remote Availability Settings Keep Remote Availability When Plugging In"),
      translate(
        "拔电后恢复系统睡眠策略。",
        "The system's sleep strategy is restored after the power has been lifted.",
      ),
    ],
    [
      "duringTasks",
      translate("执行任务时防止自动睡眠", "Remote Availability Settings Prevent Automatic Sleep When Running Tasks"),
      translate(
        "低电量、合盖和手动睡眠仍受系统限制。",
        "Low electricity, combined caps and manual sleep continue to be systematically restricted.",
      ),
    ],
    [
      "launchAtLogin",
      translate("登录后自动启动 Lumo", "Autostart Lumo after login"),
      translate(
        "启动后沿用已保存的远程接入开关。",
        "Continues the saved remote access switch after startup.",
      ),
    ],
    [
      "wakeBridge",
      translate(
        "允许手机唤醒同一局域网内的其他电脑",
        "Allow cell phones to awaken other computers in the same local area network",
      ),
      "",
    ],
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
          {translate("睡眠唤醒设置", "Remote Availability Settings Sleep and Wake Settings")}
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
            {translate(
              "需要支持网络唤醒的网卡，以及同一局域网内在线的唤醒桥。",
              "Requires network wake-up capable NICs and a bridge online in the same local network.",
            )}
          </p>
          <div className="remote-wake-field">
            <label htmlFor={`${formId}-mac`}>
              {translate("网卡 MAC 地址", "Network card MAC address")}
            </label>
            <Input
              id={`${formId}-mac`}
              aria-label={translate("唤醒网卡地址", "Wake-up network card address")}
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
            <label htmlFor={`${formId}-broadcast`}>
              {translate("局域网广播地址", "Local network broadcast address")}
            </label>
            <Input
              id={`${formId}-broadcast`}
              aria-label={translate("唤醒广播地址", "Wake-up broadcast address")}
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
              {translate("保存唤醒地址", "Save wake-up broadcast address")}
            </Button>
          </div>
        </form>
      </details>
      {!desktop && (
        <p className="muted">
          {translate("请在桌面应用中设置。", "Set wake-up address in desktop applications")}
        </p>
      )}
      <p className="muted">
        {translate(
          "关闭窗口继续运行；退出 Lumo 或注销会断开连接。",
          "After closing the window, continue running; disconnecting from Lumo or logging out will break the connection.",
        )}
      </p>
      {!!(error || status?.error) && <MessageFeedback>{error || status?.error}</MessageFeedback>}
    </div>
  );
}
