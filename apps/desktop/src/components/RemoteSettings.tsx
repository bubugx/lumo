import {
  Button as UiButton,
  confirmAction,
  Empty,
  message,
  Textarea as UiTextarea,
} from "@lumo/ui";
import { useCallback, useEffect, useId, useState } from "react";
import QRCode from "qrcode";
import {
  ChevronDown,
  Link2,
  Moon,
  RefreshCw,
  Monitor,
  Unplug,
  Copy,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { pairingLink, pairingCode } from "@lumo/protocol";
import { allowsDesktopControl, remoteScope } from "@lumo/protocol/remote-types";
import { useHub } from "../lib/store";
import { call, desktop, errorText } from "../lib/bridge";
import {
  desktopRemote,
  mobileRemote,
  startRemoteAccess,
  useRemotePresence,
  type RemoteConfig,
} from "../lib/remote";
import { currentRemoteAccess, endRemoteAccess, useRemoteAccess } from "../lib/remote-access";
import { serviceAddress } from "../lib/service";
import { RemoteAvailabilitySettings } from "./RemoteAvailabilitySettings";
import { setUsageMetricsEnabled, usageMetricsEnabled } from "../lib/usage";

export function RemoteSettings({ kind }: { kind: "desktop" | "mobile" }) {
  const {
    useRemote,
    remoteStart,
    remoteClose,
    remoteSuspend,
    newRemoteKey,
    authorizeDesktop,
    loadSavedPairing,
  } = kind === "mobile" ? mobileRemote : desktopRemote;
  const state = useRemote();
  const pairing = state.config;
  const server = serviceAddress();
  const [busy, setBusy] = useState(false);
  const notify = useHub((s) => s.notify);
  useEffect(() => {
    if (state.error) notify(state.error);
  }, [state.error, notify]);
  const [savedPairing, setSavedPairing] = useState<"loading" | "ready" | "error">(
    desktop && !state.config ? "loading" : "ready",
  );
  const readPairing = useCallback(async () => {
    setSavedPairing("loading");
    try {
      await loadSavedPairing();
      setSavedPairing("ready");
    } catch (error) {
      setSavedPairing("error");
      notify(errorText(error));
    }
  }, [loadSavedPairing, notify]);
  useEffect(() => {
    if (desktop && !useRemote.getState().config) void readPairing();
    else setSavedPairing("ready");
  }, [readPairing, useRemote]);
  const [qr, setQr] = useState("");
  const showQr = kind === "mobile";
  const [copied, setCopied] = useState(false);
  const link =
    state.config && !state.config.trusted && !state.config.revokePending
      ? pairingLink(
          state.config.server,
          state.config.room,
          state.config.mobileToken,
          state.config.key,
        )
      : "";
  const code =
    state.config && !state.config.trusted && !state.config.revokePending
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
      if (
        state.config?.trusted &&
        !(await confirmAction("重新生成连接码会永久解除当前配对，是否继续？", {
          confirmText: "重新生成",
          danger: true,
        }))
      )
        return;
      if (state.config) await remoteClose();
      const response = await call<Omit<RemoteConfig, "key" | "server">>("remote_pair", {
        server,
      });
      const config: RemoteConfig = {
        ...response,
        server,
        key: newRemoteKey(),
        scope: "collaboration_screen",
        expires: Date.now() + 5 * 60_000,
      };
      await remoteStart(config);
    } catch (e) {
      notify(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const confirmDesktopPairing = async () => {
    if (
      !(await confirmAction(
        "允许此设备查看本机各显示器的完整画面，并使用鼠标和键盘操作各应用？确认后可直接重连。",
        {
          title: "确认桌面配对",
          confirmText: "允许控制桌面",
        },
      ))
    )
      return;
    setBusy(true);
    try {
      await authorizeDesktop();
    } catch (error) {
      notify(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const pairingStatus = state.approved
    ? showQr
      ? "手机已连接"
      : "电脑已连接"
    : state.status === "connected"
      ? "等待设备连接"
      : state.status === "connecting"
        ? "正在连接中继"
        : "设备连接已断开";
  const pairingDescription = showQr
    ? "在手机 Lumo 的「设备」页扫码，首次连接需要在这台电脑上确认。"
    : "在另一台电脑点击「添加电脑」并粘贴配对串，首次连接需要在这台电脑上确认。";
  const pairingAction = (
    <UiButton className="primary" loading={busy} onClick={() => void start()}>
      {!busy && <Link2 size={14} aria-hidden="true" />}
      {pairing
        ? showQr
          ? "更换手机连接码"
          : "重新生成配对串"
        : showQr
          ? "生成手机二维码"
          : "生成配对串"}
    </UiButton>
  );
  const unpairButton = (
    <UiButton
      className="secondary"
      disabled={busy}
      onClick={async () => {
        if (
          pairing?.trusted &&
          !(await confirmAction("永久解除配对并立即断开？旧连接码将失效，重新连接需要再次配对。", {
            confirmText: "永久解除配对",
            danger: true,
          }))
        )
          return;
        setBusy(true);
        try {
          await remoteClose();
        } catch (error) {
          notify(errorText(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Unplug size={13} />
      {pairing?.revokePending ? "重试解除配对" : pairing?.trusted ? "永久解除配对" : "取消配对"}
    </UiButton>
  );
  if (pairing?.revokePending)
    return (
      <section className="remote-settings">
        <div className="remote-pairing-heading">
          <div>
            <h3>{showQr ? "手机配对" : "电脑配对"}</h3>
            <p role="status">本机已停止授权，等待中继确认解除配对。请联网后重试。</p>
          </div>
          {unpairButton}
        </div>
      </section>
    );
  const desktopAllowed = allowsDesktopControl(remoteScope(pairing?.scope));
  const needsDesktopConsent = pairing?.trusted && !desktopAllowed;
  const canCheckScreen = pairing?.trusted && desktopAllowed;
  const canDisconnect = pairing?.trusted && state.status !== "disconnected";
  const canReconnect = pairing?.trusted && state.status === "disconnected";
  return (
    <section className="remote-settings">
      {pairing || !showQr ? (
        <div className="remote-pairing-heading">
          <div>
            <h3>{showQr ? "手机配对" : "让其他电脑接入本机"}</h3>
            <p>{pairingDescription}</p>
          </div>
          {!pairing && savedPairing === "error" ? (
            <UiButton className="secondary" onClick={() => void readPairing()}>
              重试读取配对记录
            </UiButton>
          ) : savedPairing !== "loading" || pairing ? (
            pairingAction
          ) : (
            <p className="device-muted" role="status">
              正在读取配对记录…
            </p>
          )}
        </div>
      ) : savedPairing === "loading" ? (
        <p className="device-muted" role="status">
          正在读取配对记录…
        </p>
      ) : savedPairing === "error" ? (
        <Empty
          className="device-empty-state"
          size="compact"
          image={<Smartphone size={20} />}
          title="暂时无法读取配对记录"
        >
          <UiButton className="secondary" onClick={() => void readPairing()}>
            重新读取
          </UiButton>
        </Empty>
      ) : (
        <Empty
          className="device-empty-state"
          size="compact"
          image={<Smartphone size={20} />}
          title="还没有配对手机"
          description={pairingDescription}
        >
          {pairingAction}
        </Empty>
      )}
      {pairing && (
        <div className="remote-pair-card">
          <div className="remote-pairing-card-heading">
            <strong>{pairingStatus}</strong>
            {(showQr || pairing.trusted) && unpairButton}
          </div>
          {desktopAllowed && (
            <small className="remote-pairing-note">
              配对后可查看本机各显示器的完整画面并操作各应用，重连无需再次确认。Mac
              需在「隐私与安全性」中为 Lumo 开启屏幕录制和辅助功能。
            </small>
          )}
          {kind === "desktop" && !pairing.trusted && (
            <>
              <label className="computer-pairing-label" htmlFor="computer-pairing-code">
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
              <small className="remote-pairing-note">
                配对串包含设备密钥，请仅在自己的设备间传递。
              </small>
            </>
          )}
          {kind === "mobile" && !pairing.trusted && (
            <div className="mobile-pairing-entry">
              {qr ? (
                <img src={qr} alt="手机专属配对二维码" />
              ) : (
                <p role="status">正在生成二维码…</p>
              )}
            </div>
          )}
          <div className="row-actions">
            {needsDesktopConsent && (
              <UiButton
                className="secondary"
                disabled={busy}
                onClick={() => void confirmDesktopPairing()}
              >
                确认桌面配对
              </UiButton>
            )}
            {kind === "desktop" && code && (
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
            {canCheckScreen && (
              <UiButton
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void call("remote_screen_check")
                    .then(() => notify("当前桌面已解锁，系统权限检查通过。"))
                    .catch((error) => notify(errorText(error)))
                }
              >
                检查桌面权限
              </UiButton>
            )}
            {canDisconnect && (
              <UiButton
                className="secondary"
                disabled={busy}
                onClick={() => void remoteSuspend().catch((e) => notify(errorText(e)))}
              >
                断开本次连接
              </UiButton>
            )}
            {canReconnect && (
              <UiButton
                className="secondary"
                disabled={busy}
                onClick={() => void remoteStart(pairing).catch((e) => notify(errorText(e)))}
              >
                <RefreshCw size={13} />
                重新连接
              </UiButton>
            )}
            {!showQr && !pairing.trusted && unpairButton}
          </div>
        </div>
      )}
    </section>
  );
}

export function RemoteConnectionOptions({
  showMobileDownload = false,
}: {
  showMobileDownload?: boolean;
}) {
  const [telemetry, setTelemetry] = useState(usageMetricsEnabled);
  return (
    <div className="remote-connection-options">
      {showMobileDownload && (
        <details className="remote-disclosure">
          <summary>
            <Smartphone size={17} aria-hidden="true" />
            <span className="remote-disclosure-label">
              <span>下载或打开 Lumo 移动端</span>
              <small>安卓应用 · 苹果网页版</small>
            </span>
            <ChevronDown className="remote-disclosure-chevron" size={16} aria-hidden="true" />
          </summary>
          <div className="remote-disclosure-body">
            <MobileDownloadEntry />
          </div>
        </details>
      )}
      <details className="remote-disclosure">
        <summary>
          <Moon size={17} aria-hidden="true" />
          <span className="remote-disclosure-label">
            <span>休眠、唤醒与其他设置</span>
            <small>保持在线、网络唤醒和匿名使用统计</small>
          </span>
          <ChevronDown className="remote-disclosure-chevron" size={16} aria-hidden="true" />
        </summary>
        <div className="remote-disclosure-body">
          <RemoteAvailabilitySettings />
          <article className="setting-row">
            <div>
              <strong>匿名使用统计</strong>
              <p>上报功能计数、执行结果与插件标识，不含对话或文件内容。</p>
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
        </div>
      </details>
    </div>
  );
}
export function RemoteConsent({ kind = "desktop" }: { kind?: "desktop" | "mobile" }) {
  const { useRemote, approveRemote } = kind === "mobile" ? mobileRemote : desktopRemote;
  const state = useRemote();
  if (!state.pending) return null;
  const screen = allowsDesktopControl(remoteScope(state.config?.scope));
  const respond = (allow: boolean) =>
    void approveRemote(allow).catch((error) => useHub.getState().notify(errorText(error)));
  return (
    <div className="remote-consent" role="alertdialog" aria-label="确认设备连接">
      <Monitor size={21} />
      <div>
        <strong>允许「{state.peer}」连接这台电脑？</strong>
        <p>
          {screen
            ? "仅配对你信任的设备。本机解锁时，对方可查看各显示器的完整画面并操作各应用，重新连接无需再次确认。开启 Lumo 远程连接后，已配对设备还可访问会话、任务和项目。"
            : "此设备可在 Lumo 远程连接开启时访问会话、任务和项目。"}
        </p>
      </div>
      <UiButton className="secondary" onClick={() => respond(false)}>
        拒绝
      </UiButton>
      <UiButton className="primary" onClick={() => respond(true)}>
        {screen ? "允许配对与桌面控制" : "允许连接"}
      </UiButton>
    </div>
  );
}

export function RemoteAccessSettings() {
  const access = useRemoteAccess((s) => s.access);
  const { connected, sharing } = useRemotePresence();
  const descriptionId = useId();
  const [busy, setBusy] = useState(false);
  const accepting = !!access?.accepting;
  const paused = !!access && !accepting;
  const status = sharing
    ? `${sharing === "mobile" ? "手机" : "电脑"}正在控制本机桌面`
    : connected
      ? `${connected} 台远程设备已连接`
      : "等待已配对设备连接";
  const toggle = async () => {
    setBusy(true);
    try {
      const current = useRemoteAccess.getState().access;
      if (current) {
        await endRemoteAccess(current.id);
      } else {
        await startRemoteAccess();
        if (currentRemoteAccess())
          message("Lumo 远程连接已开启，已配对设备可访问会话、任务和项目。", "success");
      }
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="setting-row remote-access-settings">
      <ShieldCheck size={18} aria-hidden="true" />
      <div>
        <strong>允许 Lumo 远程连接</strong>
        <p id={descriptionId}>
          {paused
            ? "Lumo 远程连接已暂停。请重试关闭以保存设置。"
            : "默认关闭。开启后，已配对设备可访问本机的 Lumo 会话、任务和项目。配对、远程桌面和正在进行的桌面操作独立于这个开关。"}
        </p>
        {(accepting || connected > 0 || sharing) && <p role="status">{status}</p>}
      </div>
      {paused ? (
        <UiButton className="secondary" loading={busy} onClick={() => void toggle()}>
          重试关闭
        </UiButton>
      ) : (
        <UiButton
          className={`toggle ${accepting ? "on" : ""}`}
          role="switch"
          aria-label="允许 Lumo 远程连接"
          aria-describedby={descriptionId}
          aria-checked={accepting}
          aria-busy={busy}
          disabled={busy}
          onClick={() => void toggle()}
        >
          <span />
        </UiButton>
      )}
    </article>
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
        <div className="lumo-segmented" role="group" aria-label="移动端系统">
          <UiButton
            type="button"
            aria-pressed={platform === "android"}
            onClick={() => setPlatform("android")}
          >
            安卓应用
          </UiButton>
          <UiButton
            type="button"
            aria-pressed={platform === "ios"}
            onClick={() => setPlatform("ios")}
          >
            苹果网页版
          </UiButton>
        </div>
        <p>
          {platform === "android"
            ? "安装后，从「设备」页扫描这台电脑的配对码。"
            : "扫码打开网页版，可添加到 Safari 主屏幕，再从「设备」页扫描配对码。"}
        </p>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            if (!desktop) return;
            event.preventDefault();
            void call("remote_open_mobile_download", { platform }).catch((error) =>
              notify("无法打开移动端入口：" + errorText(error)),
            );
          }}
        >
          {platform === "android" ? "打开安卓应用下载页面" : "打开苹果网页版入口"}
        </a>
      </div>
      <div className="mobile-download-qr">
        {qr ? (
          <img src={qr} alt={platform === "android" ? "扫码下载安卓应用" : "扫码打开苹果网页版"} />
        ) : (
          <span role="status" className="loading-spinner" aria-label="正在生成入口二维码" />
        )}
        <small>{platform === "android" ? "安卓应用下载" : "苹果网页版"}</small>
      </div>
    </div>
  );
}
