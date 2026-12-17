import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { RemoteAvailability } from "@lumo/protocol/remote-types";
import { call, desktop, errorText } from "../lib/bridge";
import { MessageFeedback, Button } from "@lumo/ui";

export function RemoteAvailabilitySettings() {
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
    ["onPower", "接电时保持远程可用", "允许熄屏和锁屏，拔电后恢复系统睡眠策略。"],
    ["duringTasks", "执行任务时防止自动睡眠", "低电量、合盖和手动睡眠仍受系统限制。"],
    ["launchAtLogin", "登录后自动恢复", "登录后在后台启动并恢复手机连接；磁盘解锁遵循系统要求。"],
    ["wakeBridge", "为其他电脑提供局域网唤醒", "已配对手机可通过本机唤醒同一局域网中的电脑。"],
  ] as const;
  return (
    <div className="remote-availability-settings">
      <div className="settings-heading">
        <div>
          <h3>远程可用性</h3>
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
        <summary>睡眠唤醒设置</summary>
        <p>需要支持网络唤醒的网卡和同一局域网内的在线唤醒桥。保存后可在手机端选择唤醒桥。</p>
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
          onClick={() => void save({ wakeMac: mac.trim(), wakeBroadcast: broadcast.trim() })}
        >
          保存唤醒地址
        </Button>
        <p>能否唤醒取决于网卡、睡眠状态和供电；手机会等待电脑实际上线。</p>
      </details>
      <p className="muted">关闭窗口继续运行；退出 Lumo 或注销会断开连接。</p>
      {!!(error || status?.error) && <MessageFeedback>{error || status?.error}</MessageFeedback>}
    </div>
  );
}
