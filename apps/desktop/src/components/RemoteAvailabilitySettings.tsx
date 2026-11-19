import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { RemoteAvailability } from "@lumo/protocol/remote-types";
import { call, desktop, errorText } from "../lib/bridge";
import { Button } from "@lumo/ui";

export function RemoteAvailabilitySettings() {
  const [status, setStatus] = useState<RemoteAvailability>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mac, setMac] = useState("");
  const [broadcast, setBroadcast] = useState("255.255.255.255");
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    const subscription = listen<RemoteAvailability>(
      "remote-availability",
      (e) => {
        if (active) setStatus(e.payload);
      },
    );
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
      "接电时保持远程可用",
      "允许电脑熄屏和锁屏，手机仍可随时发起工作。拔下电源后恢复系统的空闲睡眠策略。",
    ],
    [
      "duringTasks",
      "执行任务时防止自动睡眠",
      "保护正在运行的任务；低电量、合盖或手动睡眠仍由系统决定。",
    ],
    [
      "launchAtLogin",
      "登录后自动恢复",
      "登录当前账户后在后台启动 Lumo，恢复已保存的手机连接。重启后的磁盘解锁仍需按系统要求完成。",
    ],
    [
      "wakeBridge",
      "为其他电脑提供局域网唤醒",
      "允许已配对的手机通过这台在线电脑唤醒同一局域网中的设备。",
    ],
  ] as const;
  return (
    <div className="remote-availability-settings">
      <div className="settings-heading">
        <div>
          <h3>离开电脑后继续工作</h3>
          <p role="status">
            {!desktop
              ? "请在桌面应用中设置。"
              : !status
                ? "正在读取电脑状态…"
                : status.preventingSleep
                  ? "后台保持运行 · 可以熄屏和锁屏"
                  : status.powerSource === "battery"
                    ? "正在使用电池 · 按系统电源策略运行"
                    : "当前允许系统自动睡眠"}
          </p>
        </div>
      </div>
      {toggles.map(([key, label, description]) => (
        <article className="setting-row" key={key}>
          <div>
            <strong>{label}</strong>
            <p>{description}</p>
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
      <details style={{ margin: "16px 0" }}>
        <summary>配置这台电脑的睡眠唤醒</summary>
        <p>
          需要支持网络唤醒的网卡，以及同一局域网中另一台在线的唤醒桥。保存地址后，可在手机的连接管理中选择唤醒桥。
        </p>
        <label style={{ display: "block", margin: "10px 0" }}>
          网卡 MAC 地址
          <input
            aria-label="唤醒网卡地址"
            value={mac}
            placeholder="00:11:22:33:44:55"
            onChange={(e) => setMac(e.target.value)}
          />
        </label>
        <label style={{ display: "block", margin: "10px 0" }}>
          局域网广播地址
          <input
            aria-label="唤醒广播地址"
            value={broadcast}
            onChange={(e) => setBroadcast(e.target.value)}
          />
        </label>
        <Button
          className="secondary"
          disabled={busy || !status}
          onClick={() =>
            void save({ wakeMac: mac.trim(), wakeBroadcast: broadcast.trim() })
          }
        >
          保存唤醒地址
        </Button>
        <p>
          网卡、系统睡眠状态和供电条件决定能否唤醒。发送成功后，手机会继续等待电脑实际上线。
        </p>
      </details>
      <p className="muted">
        关闭主窗口后仍在后台运行；使用菜单“退出
        Lumo”会停止远程连接。注销后不运行，重新登录后可自动恢复。
      </p>
      {!!(error || status?.error) && (
        <p role="alert">{error || status?.error}</p>
      )}
    </div>
  );
}
