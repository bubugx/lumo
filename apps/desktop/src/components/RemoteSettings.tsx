import { t as translate } from "../lib/i18n";
import {
  Button as UiButton,
  Empty,
  Input as UiInput,
  MessageFeedback,
  message,
  Textarea as UiTextarea,
} from "@lumo/ui";
import { useEffect, useId, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  ChevronDown,
  Link2,
  Moon,
  QrCode,
  Monitor,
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
  isMobileRemoteChannel,
} from "../lib/remote";
import { currentRemoteAccess, endRemoteAccess, useRemoteAccess } from "../lib/remote-access";
import { serviceAddress } from "../lib/service";
import { RemoteAvailabilitySettings } from "./RemoteAvailabilitySettings";
import { setUsageMetricsEnabled, usageMetricsEnabled } from "../lib/usage";
import {
  cancelPairing,
  loadRemotePairings,
  startPairing,
  useRemotePairings,
  type PairingKind,
  type RemotePairing,
} from "../lib/remote-pairings";
import { AuthorizedComputerRow, useAuthorizedComputers } from "./AuthorizedComputers";
import { PairedDeviceRow } from "./PairedDeviceRow";
import { Modal } from "./Modal";

export function RemoteSettings({ kind }: { kind: PairingKind }) {
  const hosts = useRemotePairings((state) => state.hosts);
  const loaded = useRemotePairings((state) => state.loaded);
  const loadError = useRemotePairings((state) => state.error);
  const mobile = kind === "mobile";
  const headingId = useId();
  const [pairing, setPairing] = useState(false);
  const authorized = useAuthorizedComputers(!mobile);
  const paired = hosts.filter((host) => {
    const { config } = host.useRemote.getState();
    return (
      isMobileRemoteChannel(host.channel) === mobile && (config?.trusted || config?.revokePending)
    );
  });
  return (
    <section aria-labelledby={headingId}>
      <div className="remote-pairing-heading">
        <h3 id={headingId}>
          {mobile
            ? translate("已配对手机", "Paired Phone")
            : translate("已授权访问这台电脑", "Access to this computer has been authorized")}
        </h3>
        <UiButton className="primary" onClick={() => setPairing(true)}>
          {mobile ? (
            <QrCode size={15} aria-hidden="true" />
          ) : (
            <Link2 size={15} aria-hidden="true" />
          )}
          {mobile
            ? translate("生成手机二维码", "Generating phone QR code")
            : translate("生成配对串", "Engineer.")}
        </UiButton>
      </div>
      {(loadError || authorized.error) && (
        <div className="remote-pairing-feedback">
          <MessageFeedback>{loadError || authorized.error}</MessageFeedback>
          <UiButton
            className="secondary"
            onClick={() => {
              void loadRemotePairings().catch(() => {});
              void authorized.refresh();
            }}
          >
            {translate("重试读取设备", "Retry reading device")}
          </UiButton>
        </div>
      )}
      {paired.length || authorized.items.length ? (
        <div className="device-list">
          {paired.map((host) => (
            <DirectPairingRow key={host.channel} host={host} mobile={mobile} />
          ))}
          {authorized.items.map((item) => (
            <AuthorizedComputerRow key={item.channel} item={item} refresh={authorized.refresh} />
          ))}
        </div>
      ) : !loaded ? (
        <p className="device-muted" role="status">
          {translate("正在读取配对设备…", "Loading paired devices…")}
        </p>
      ) : (
        !loadError &&
        !authorized.error && (
          <Empty
            className="device-empty-state"
            size="compact"
            image={mobile ? <Smartphone size={20} /> : <Monitor size={20} />}
            title={
              mobile
                ? translate("还没有配对手机", "No phone has been paired yet.")
                : translate("还没有授权其他电脑", "No other computers have been authorized yet.")
            }
            description={
              mobile
                ? translate(
                    "生成二维码后，在手机 Lumo 的「设备」页扫码。",
                    'After generating the QR code, scan it on the Lumo device\'s "Devices" page on your phone.',
                  )
                : undefined
            }
          />
        )
      )}
      {pairing && <PairingModal kind={kind} onClose={() => setPairing(false)} />}
    </section>
  );
}

function DirectPairingRow({ host, mobile }: { host: RemotePairing; mobile: boolean }) {
  const { config, peer, status, approved } = host.useRemote();
  const [name, setName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!config?.trusted && !config?.revokePending) return null;
  const displayName =
    config.peerName ||
    peer ||
    (mobile
      ? translate("已配对手机", "Paired Phone")
      : translate("已授权电脑", "Generate pairing string."));
  return (
    <>
      <PairedDeviceRow
        name={displayName}
        identifier={config.room.slice(-8)}
        mobile={mobile}
        online={approved}
        connecting={status === "connecting"}
        revokePending={config.revokePending}
        desktopAllowed={allowsDesktopControl(remoteScope(config.scope))}
        setPermission={host.setDesktopPermission}
        disconnect={host.remoteSuspend}
        reconnect={async () => {
          await host.initRemote();
          await host.remoteStart(config);
        }}
        revoke={host.remoteClose}
        rename={
          mobile
            ? () => {
                setName(displayName);
                setError("");
              }
            : undefined
        }
      />
      {name !== undefined && (
        <Modal title={translate("重命名手机", "Execution computer authorized.")} onClose={() => setName(undefined)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (saving || !name.trim()) return;
              setSaving(true);
              void host
                .savePeerName(config.room, name.trim())
                .then(() => setName(undefined))
                .catch((error) => setError(errorText(error)))
                .finally(() => setSaving(false));
            }}
          >
            <UiInput
              aria-label={translate("手机名称", "Re-name phone.")}
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <div className="modal-actions">
              <UiButton className="secondary" type="button" onClick={() => setName(undefined)}>
                {translate("取消", "Cancel")}
              </UiButton>
              <UiButton className="primary" loading={saving} disabled={!name.trim()}>
                {translate("保存名称", "Save Name")}
              </UiButton>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function PairingModal({ kind, onClose }: { kind: PairingKind; onClose: () => void }) {
  const mobile = kind === "mobile";
  const [invitation, setInvitation] = useState<RemotePairing>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    let host: RemotePairing | undefined;
    void startPairing(kind, abort.signal)
      .then((value) => {
        host = value;
        if (abort.signal.aborted) void cancelPairing(value).catch(() => {});
        else setInvitation(value);
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(errorText(error));
      });
    return () => {
      abort.abort();
      if (host)
        void cancelPairing(host).catch((error) => useHub.getState().notify(errorText(error)));
    };
  }, [kind, attempt]);
  const regenerate = () => {
    setError("");
    setInvitation(undefined);
    setAttempt((value) => value + 1);
  };
  return (
    <Modal
      title={
        mobile
          ? translate("手机配对二维码", "Phone pairing QR code")
          : translate("这台电脑的配对串", "This computer’s pairing code")
      }
      className="remote-pairing-modal"
      onClose={onClose}
    >
      {invitation ? (
        <PairingInvitation
          host={invitation}
          mobile={mobile}
          onDone={onClose}
          onRegenerate={regenerate}
        />
      ) : error ? (
        <>
          <MessageFeedback>{error}</MessageFeedback>
          <div className="modal-actions">
            <UiButton className="primary" onClick={regenerate}>
              {translate("重新生成", "Regenerate")}
            </UiButton>
          </div>
        </>
      ) : (
        <p className="device-muted" role="status">
          {translate("正在生成配对邀请…", "Generating pairing invitation…")}
        </p>
      )}
    </Modal>
  );
}

function PairingInvitation({
  host,
  mobile,
  onDone,
  onRegenerate,
}: {
  host: RemotePairing;
  mobile: boolean;
  onDone: () => void;
  onRegenerate: () => void;
}) {
  const { config, peer, pending, error } = host.useRemote();
  const [qr, setQr] = useState("");
  const [qrError, setQrError] = useState("");
  const [copied, setCopied] = useState(false);
  const notify = useHub((state) => state.notify);
  const link =
    config && !config.trusted && mobile
      ? pairingLink(config.server, config.room, config.mobileToken, config.key)
      : "";
  const code =
    config && !config.trusted && !mobile
      ? pairingCode(config.server, config.room, config.mobileToken, config.key)
      : "";
  useEffect(() => {
    if (!link) return;
    let live = true;
    void QRCode.toDataURL(link, { margin: 4, width: 240 })
      .then((value) => {
        if (live) setQr(value);
      })
      .catch((error) => {
        if (live) setQrError(errorText(error));
      });
    return () => {
      live = false;
    };
  }, [link]);
  if (config?.trusted)
    return (
      <>
        <p role="status">
          {translate("已与「", "Phone Name.")}
          {config.peerName || peer}
          {translate("」配对。", " Remote Settings paired with \"Phone Name\".")}
        </p>
        <div className="modal-actions">
          <UiButton className="primary" onClick={onDone}>
            {translate("完成", "Client Updates Completed")}
          </UiButton>
        </div>
      </>
    );
  if (!config || qrError)
    return (
      <>
        {qrError ? (
          <MessageFeedback>{qrError}</MessageFeedback>
        ) : (
          <p role="status">
            {translate("此配对邀请已结束。", "This pairing invitation has ended.")}
          </p>
        )}
        <div className="modal-actions">
          <UiButton className="primary" onClick={onRegenerate}>
            {translate("重新生成", "Regenerate")}
          </UiButton>
        </div>
      </>
    );
  return (
    <>
      {pending ? (
        <PairingConsent host={host} inline />
      ) : (
        <div className="remote-pairing-content">
          <p>
            {mobile
              ? translate(
                  "在手机 Lumo 的「设备」页扫描二维码。",
                  "Scan the QR code from the Devices page in Lumo on your phone.",
                )
              : translate(
                  "在另一台电脑的「添加电脑」中粘贴配对串。",
                  "On the other computer, select Add Computer and paste this code.",
                )}
          </p>
          {mobile ? (
            <div className="mobile-pairing-entry">
              {qr ? (
                <img src={qr} alt={translate("手机专属配对二维码", "Phone pairing QR code")} />
              ) : (
                <p role="status">{translate("正在生成二维码…", "Generating QR code…")}</p>
              )}
            </div>
          ) : (
            <>
              <UiTextarea
                aria-label={translate("这台电脑的配对串", "This computer’s pairing code")}
                className="computer-pairing-code"
                readOnly
                value={code}
                onFocus={(event) => event.currentTarget.select()}
                spellCheck={false}
              />
            </>
          )}
          <small className="remote-pairing-note">
            {translate(
              "邀请在 5 分钟内有效。请仅在信任的设备之间分享。",
              "This invitation expires in 5 minutes. Share it only with trusted devices.",
            )}
          </small>
          {error && <MessageFeedback>{error}</MessageFeedback>}
        </div>
      )}
      {!pending && (
        <div className="modal-actions">
          <UiButton className="secondary" onClick={onDone}>
            {translate("取消配对", "Cancel pairing.")}
          </UiButton>
          {!mobile && (
            <UiButton
              className="primary"
              onClick={() =>
                void navigator.clipboard
                  .writeText(code)
                  .then(() => setCopied(true))
                  .catch((error) => notify(errorText(error)))
              }
            >
              <Copy size={14} aria-hidden="true" />
              {copied
                ? translate("已复制配对串", "Pairing code has been copied")
                : translate("复制配对串", "Copy pairing string.")}
            </UiButton>
          )}
        </div>
      )}
    </>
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
              <span>
                {translate(
                  "下载或打开 Lumo 移动端",
                  "RemoteSettings Download or open Lumo mobile app.",
                )}
              </span>
              <small>
                {translate(
                  "安卓应用 · 苹果网页版",
                  "RemoteSettings Android app · Apple web version.",
                )}
              </small>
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
            <span>{translate("休眠、唤醒与其他设置", "Sleep, wake, and other settings")}</span>
            <small>
              {translate(
                "保持在线、网络唤醒和匿名使用统计",
                "RemoteSettings keeps online, network wake-up, and anonymous usage statistics.",
              )}
            </small>
          </span>
          <ChevronDown className="remote-disclosure-chevron" size={16} aria-hidden="true" />
        </summary>
        <div className="remote-disclosure-body">
          <RemoteAvailabilitySettings />
          <article className="setting-row">
            <div>
              <strong>{translate("匿名使用统计", "Anonymous usage statistics")}</strong>
              <p>
                {translate(
                  "上报功能计数、执行结果、插件标识与赞助卡片操作，不含对话或文件内容。",
                  "Report functional counts, results of implementation, plugin identification and sponsoring card operations that do not contain dialogue or document content.",
                )}
              </p>
            </div>
            <UiButton
              className={`toggle ${telemetry ? "on" : ""}`}
              aria-label={translate("匿名使用统计", "Anonymous usage statistics")}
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
  return <PairingConsent host={kind === "mobile" ? mobileRemote : desktopRemote} />;
}

function PairingConsent({ host, inline = false }: { host: RemotePairing; inline?: boolean }) {
  const { pending, peer } = host.useRemote();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!pending) return null;
  const respond = async (allow: boolean) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await host.approveRemote(allow);
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div
      className={inline ? "remote-pairing-consent" : "remote-consent"}
      role={inline ? "group" : "alertdialog"}
      aria-label={translate("确认设备连接", "Confirm device connection")}
    >
      <Monitor size={21} aria-hidden="true" />
      <div>
        <strong>
          {translate("允许「", "Allow \"Remote Settings\" pairing string.")}
          {peer}
          {translate("」连接这台电脑？", "» Connect this computer?")}
        </strong>
        <p>
          {translate(
            "配对后可访问会话、任务和项目。控屏需另行授权。",
            "You can access sessions, tasks, and items after pairing.",
          )}
        </p>
      </div>
      <UiButton className="secondary" disabled={busy} onClick={() => void respond(false)}>
        {translate("拒绝", "Reject")}
      </UiButton>
      <UiButton className="primary" disabled={busy} onClick={() => void respond(true)}>
        {translate("允许连接", "RemoteSettings allow connection")}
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
  const label = translate("允许远程协作", "Allow remote collaboration");
  const status = sharing
    ? translate(
        "{0}正在控制本机桌面",
        "{0} is controlling the local desktop",
        isMobileRemoteChannel(sharing)
          ? translate("手机", "RemoteSettings phone")
          : translate("电脑", "RemoteSettings computer"),
      )
    : connected
      ? translate(
          "{0} 台远程设备已连接",
          "RemoteSettings {0} remote devices are connected.",
          connected,
        )
      : "";
  const toggle = async () => {
    setBusy(true);
    try {
      const current = useRemoteAccess.getState().access;
      if (current) {
        await endRemoteAccess(current.id);
      } else {
        await startRemoteAccess();
        if (currentRemoteAccess())
          message(
            translate(
              "远程协作已开启。已配对设备现在可以访问本机的会话、任务和项目。",
              "Remote collaboration is on. Paired devices can now access this computer’s conversations, tasks, and projects.",
            ),
            "success",
          );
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
        <strong>{label}</strong>
        <p id={descriptionId}>
          {paused
            ? translate(
                "远程协作已暂停。请重试关闭以保存设置。",
                "Remote collaboration is paused. Try turning it off again to save the setting.",
              )
            : translate(
                "统一管理已配对设备对本机会话、任务和项目的访问。控屏权限按设备单独设置。",
                "Manage access to this computer’s conversations, tasks, and projects for all paired devices. Set desktop control separately for each device.",
              )}
        </p>
        {status && <p role="status">{status}</p>}
      </div>
      {paused ? (
        <UiButton className="secondary" loading={busy} onClick={() => void toggle()}>
          {translate("重试关闭", "RemoteSettings retry close")}
        </UiButton>
      ) : (
        <UiButton
          className={`toggle ${accepting ? "on" : ""}`}
          role="switch"
          aria-label={label}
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
        <div
          className="lumo-segmented"
          role="group"
          aria-label={translate("移动端系统", "Mobile operating system")}
        >
          <UiButton
            type="button"
            aria-pressed={platform === "android"}
            onClick={() => setPlatform("android")}
          >
            {translate("安卓应用", "RemoteSettings Android app")}
          </UiButton>
          <UiButton
            type="button"
            aria-pressed={platform === "ios"}
            onClick={() => setPlatform("ios")}
          >
            {translate("苹果网页版", "Apple Web Version")}
          </UiButton>
        </div>
        <p>
          {platform === "android"
            ? translate(
                "安装后，从「设备」页扫描这台电脑的配对码。",
                'After installation, scan the computer\'s matching code from the " device " page.',
              )
            : translate(
                "扫码打开网页版，可添加到 Safari 主屏幕，再从「设备」页扫描配对码。",
                "Open the web page code and add it to the Safari home screen, then scan the device pages for pairing.",
              )}
        </p>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            if (!desktop) return;
            event.preventDefault();
            void call("remote_open_mobile_download", { platform }).catch((error) =>
              notify(
                translate("无法打开移动端入口：", "Could not open the mobile connection page: ") +
                  errorText(error),
              ),
            );
          }}
        >
          {platform === "android"
            ? translate("打开安卓应用下载页面", "RemoteSettings Open Android App Download Page")
            : translate("打开苹果网页版入口", "RemoteSettings Open Apple Web Version Entry")}
        </a>
      </div>
      <div className="mobile-download-qr">
        {qr ? (
          <img
            src={qr}
            alt={
              platform === "android"
                ? translate("扫码下载安卓应用", "RemoteSettings Scan to Download Android App")
                : translate("扫码打开苹果网页版", "RemoteSettings Scan to Open Apple Web Version")
            }
          />
        ) : (
          <span
            role="status"
            className="loading-spinner"
            aria-label={translate("正在生成入口二维码", "Generating access QR code")}
          />
        )}
        <small>
          {platform === "android"
            ? translate("安卓应用下载", "RemoteSettings Android App Download")
            : translate("苹果网页版", "Apple Web Version")}
        </small>
      </div>
    </div>
  );
}
