import { Button as UiButton, Textarea as UiTextarea } from "@lumo/ui";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  Link2,
  RefreshCw,
  ShieldCheck,
  Monitor,
  Unplug,
  Copy,
} from "lucide-react";
import { pairingLink, pairingCode } from "@lumo/protocol";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useHub } from "../lib/store";
import { call, desktop, errorText } from "../lib/bridge";
import { desktopRemote, mobileRemote, type RemoteConfig } from "../lib/remote";
import { serviceAddress } from "../lib/service";
import { RemoteAvailabilitySettings } from "./RemoteAvailabilitySettings";
import {
  setUsageMetricsEnabled,
  usageMetricsEnabled,
  useUsageStatus,
  flushUsageMetrics,
} from "../lib/usage";
export function RemoteSettings({
  kind = "desktop",
}: {
  kind?: "desktop" | "mobile";
}) {
  const {
    useRemote,
    remoteStart,
    remoteClose,
    rememberRemote,
    restoreRemote,
    newRemoteKey,
  } = kind === "mobile" ? mobileRemote : desktopRemote;
  const state = useRemote();
  const server = serviceAddress();
  const [busy, setBusy] = useState(false);
  const notify = useHub((s) => s.notify);
  useEffect(() => {
    if (state.error) notify(state.error);
  }, [state.error, notify]);
  const [qr, setQr] = useState("");
  const showQr = kind === "mobile";
  const [copied, setCopied] = useState(false);
  const [telemetry, setTelemetry] = useState(usageMetricsEnabled);
  const usage = useUsageStatus();
  const link = state.config
    ? pairingLink(
        state.config.server,
        state.config.room,
        state.config.mobileToken,
        state.config.key,
      )
    : "";
  const code = state.config
    ? pairingCode(
        state.config.server,
        state.config.room,
        state.config.mobileToken,
        state.config.key,
      )
    : "";
  useEffect(() => {
    let active = true;
    setQr("");
    if (link && showQr)
      void QRCode.toDataURL(link, {
        margin: 2,
        width: 240,
        color: { dark: "#34313e", light: "#ffffff" },
      })
        .then((value) => {
          if (active) setQr(value);
        })
        .catch((e) => {
          if (active) notify(errorText(e));
        });
    return () => {
      active = false;
    };
  }, [link, showQr]);
  useEffect(() => {
    setCopied(false);
  }, [code]);
  const start = async () => {
    setBusy(true);
    try {
      if (state.config) await remoteClose();
      const response = await call<Omit<RemoteConfig, "key" | "server">>(
        "remote_pair",
        { server },
      );
      const config = { ...response, server, key: newRemoteKey() };
      await remoteStart(config);
      void rememberRemote(config).catch(() => {
        if (useRemote.getState().config?.room === config.room)
          notify("连接已建立，但无法保存到应用目录；应用退出后请重新配对。");
      });
    } catch (e) {
      notify(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="remote-settings">
      <div className="settings-heading">
        <div>
          <h2>{kind === "mobile" ? "手机扫码连接" : "连接这台电脑"}</h2>
          <p>
            {kind === "mobile"
              ? "使用移动端扫描专属二维码，在这台电脑确认即可。手机绑定与电脑协作独立管理。"
              : "生成配对串，在调度电脑上添加，最后在这台电脑确认连接。"}
          </p>
        </div>
        <UiButton
          className="primary"
          disabled={busy}
          onClick={() => void start()}
        >
          <Link2 size={14} />
          {busy
            ? "正在生成…"
            : state.config
              ? kind === "mobile"
                ? "更换手机连接码"
                : "重新生成配对串"
              : kind === "mobile"
                ? "生成手机二维码"
                : "生成配对串"}
        </UiButton>
      </div>
      {!state.config && (
        <UiButton
          className="secondary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await restoreRemote();
            } catch (e) {
              notify(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          恢复已配对设备
        </UiButton>
      )}
      {state.config && (
        <div className="remote-pair-card">
          <div className="computer-pairing-content">
            <strong>
              {state.approved
                ? "控制设备已连接"
                : state.status === "connected"
                  ? "等待控制设备连接"
                  : "远程连接已断开"}
            </strong>
            {kind === "desktop" && (
              <>
                <p>
                  将配对串粘贴到调度电脑的「设备与协作 →
                  添加电脑」，发起连接后，在这台电脑上确认。
                  配对成功后可分配任务并汇总结果，重启或网络中断后自动恢复。重新生成或解除配对会使原配对信息失效。
                </p>
                <label
                  className="computer-pairing-label"
                  htmlFor="computer-pairing-code"
                >
                  这台电脑的配对串
                </label>
                <UiTextarea
                  id="computer-pairing-code"
                  className="computer-pairing-code"
                  aria-label="这台电脑的配对串"
                  readOnly
                  value={code}
                  onFocus={(event) => event.currentTarget.select()}
                  spellCheck={false}
                />
                <small>配对串包含设备密钥，请仅在自己的设备间传递。</small>
              </>
            )}
            {kind === "mobile" && (
              <div className="mobile-pairing-entry">
                {qr ? (
                  <img src={qr} alt="手机专属配对二维码" />
                ) : (
                  <p role="status">正在生成二维码…</p>
                )}
                <p>打开 Lumo 移动端扫码，然后在这台电脑确认连接。</p>
              </div>
            )}
            <div className="row-actions">
              {kind === "desktop" && (
                <UiButton
                  className="secondary"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(code)
                      .then(() => setCopied(true))
                      .catch((e) => notify(errorText(e)))
                  }
                >
                  <Copy size={13} />
                  {copied ? "已复制配对串" : "复制配对串"}
                </UiButton>
              )}
              {state.status === "disconnected" && (
                <UiButton
                  className="secondary"
                  onClick={() =>
                    void remoteStart(state.config!).catch((e) =>
                      notify(errorText(e)),
                    )
                  }
                >
                  <RefreshCw size={13} />
                  重新连接
                </UiButton>
              )}
              <UiButton
                className="secondary"
                onClick={() =>
                  void remoteClose().catch((e) => notify(errorText(e)))
                }
              >
                <Unplug size={13} />
                解除配对
              </UiButton>
            </div>
          </div>
        </div>
      )}
      <div className="remote-privacy">
        <ShieldCheck size={17} />
        <p>
          控制消息使用 AES-256-GCM 端到端加密。服务仅转发密文；设备操作受当前
          Agent 审批机制约束，新建会话使用逐项审批。
        </p>
      </div>
      {kind === "mobile" && <MobileDownloadEntry />}
      {kind === "mobile" && <RemoteAvailabilitySettings />}
      <article className="setting-row">
        <div>
          <strong>匿名使用统计</strong>
          <p>
            默认开启，可随时关闭。仅上报启动次数、Agent
            执行完成及失败计数和随机安装标识，不包含对话、文件、模型信息或错误内容。关闭立即停止后续上报。
          </p>
        </div>
        <UiButton
          className={`toggle ${telemetry ? "on" : ""}`}
          aria-label="匿名使用统计"
          aria-pressed={telemetry}
          onClick={() => {
            setTelemetry(!telemetry);
            setUsageMetricsEnabled(!telemetry);
          }}
        >
          <span />
        </UiButton>
      </article>
      {telemetry && (
        <div className="usage-sync-status" role="status">
          <span>
            {usage.phase === "sending"
              ? "正在同步匿名统计…"
              : usage.phase === "error"
                ? `统计同步失败：${usage.error}`
                : usage.lastSent
                  ? `最近同步：${new Date(usage.lastSent).toLocaleTimeString()}`
                  : "等待同步匿名统计"}
          </span>
          <UiButton
            className="secondary"
            disabled={usage.phase === "sending"}
            onClick={() => void flushUsageMetrics()}
          >
            立即同步
          </UiButton>
        </div>
      )}
    </section>
  );
}
export function RemoteConsent({
  kind = "desktop",
}: {
  kind?: "desktop" | "mobile";
}) {
  const { useRemote, approveRemote } =
    kind === "mobile" ? mobileRemote : desktopRemote;
  const state = useRemote();
  if (!state.pending) return null;
  return (
    <div
      className="remote-consent"
      role="alertdialog"
      aria-label="确认设备连接"
    >
      <Monitor size={21} />
      <div>
        <strong>允许「{state.peer}」连接这台电脑？</strong>
        <p>允许后可以查看对话、创建任务、停止执行并回应审批。</p>
      </div>
      <UiButton className="secondary" onClick={() => void approveRemote(false)}>
        拒绝
      </UiButton>
      <UiButton className="primary" onClick={() => void approveRemote(true)}>
        允许连接
      </UiButton>
    </div>
  );
}

function MobileDownloadEntry() {
  const [platform, setPlatform] = useState<"android" | "ios">("android");
  const [qr, setQr] = useState("");
  const notify = useHub((s) => s.notify);
  const url = new URL("/connect", serviceAddress());
  url.searchParams.set("platform", platform);
  const href = url.href;
  useEffect(() => {
    let live = true;
    setQr("");
    void QRCode.toDataURL(href, { width: 176, margin: 2 })
      .then((value) => {
        if (live) setQr(value);
      })
      .catch((error) => {
        if (live) notify(errorText(error));
      });
    return () => {
      live = false;
    };
  }, [href, notify]);
  return (
    <div className="mobile-download-entry">
      <div className="mobile-download-copy">
        <strong>下载或打开移动端</strong>
        <div className="mobile-platforms" role="group" aria-label="移动端系统">
          <UiButton
            className="secondary"
            aria-pressed={platform === "android"}
            onClick={() => setPlatform("android")}
          >
            安卓应用
          </UiButton>
          <UiButton
            className="secondary"
            aria-pressed={platform === "ios"}
            onClick={() => setPlatform("ios")}
          >
            苹果网页版
          </UiButton>
        </div>
        <p>
          {platform === "android"
            ? "使用安卓手机扫码下载应用，安装后扫描上方的手机配对二维码。"
            : "使用苹果手机扫码打开网页版，可在 Safari 中添加到主屏幕，再扫描上方的手机配对二维码。"}
        </p>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            if (!desktop) return;
            event.preventDefault();
            void openUrl(href).catch((error) =>
              notify("无法打开移动端入口：" + errorText(error)),
            );
          }}
        >
          {platform === "android"
            ? "打开安卓应用下载页面"
            : "打开苹果网页版入口"}
        </a>
        <small>
          此二维码用于获取移动端；绑定这台电脑请使用上方的手机配对二维码。
        </small>
      </div>
      <div className="mobile-download-qr">
        {qr ? (
          <img
            src={qr}
            alt={
              platform === "android" ? "扫码下载安卓应用" : "扫码打开苹果网页版"
            }
          />
        ) : (
          <span
            role="status"
            className="loading-spinner"
            aria-label="正在生成入口二维码"
          />
        )}
        <small>{platform === "android" ? "安卓应用下载" : "苹果网页版"}</small>
      </div>
    </div>
  );
}
