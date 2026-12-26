import { t as translate } from "../lib/i18n";
import { settingsMessage } from "../lib/settings-messages";
import { Button, confirmAction } from "@lumo/ui";
import { Monitor, Smartphone } from "lucide-react";
import { useRef, useState } from "react";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { Menu } from "./Select";

export function PairedDeviceRow({
  name,
  identifier,
  mobile,
  online,
  connecting,
  revokePending,
  desktopAllowed,
  setPermission,
  disconnect,
  reconnect,
  revoke,
  rename,
}: {
  name: string;
  identifier: string;
  mobile?: boolean;
  online?: boolean;
  connecting?: boolean;
  revokePending?: boolean;
  desktopAllowed?: boolean;
  setPermission: (enabled: boolean) => Promise<unknown>;
  disconnect: () => Promise<unknown>;
  reconnect: () => Promise<unknown>;
  revoke: () => Promise<unknown>;
  rename?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const controlLabel = translate("允许控屏", "Allow desktop control");
  const target = `「${name}」（${identifier}）`;
  const perform = async (action: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      useHub.getState().notify(settingsMessage(errorText(error)));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <article className="device-list-row paired-device-row" aria-label={name}>
      <div className="paired-device-info">
        <div className="device-card-heading">
          {mobile ? <Smartphone size={18} /> : <Monitor size={18} />}
          <strong>{name}</strong>
          <span
            className={`device-status ${revokePending ? "waiting" : online ? "connected" : connecting ? "connecting" : "offline"}`}
            role="status"
          >
            <i aria-hidden="true" />
            {revokePending
              ? translate("待撤销", "To be withdrawn")
              : online
                ? translate("已连接", "Connected")
                : connecting
                  ? translate("连接中", "Connecting")
                  : translate("未连接", "Not connected")}
          </span>
        </div>
        <small className="device-pairing-fingerprint">{identifier}</small>
      </div>
      <div className="device-list-actions paired-device-actions">
        {!revokePending && (
          <>
            <Button
              className="text-button paired-device-permission"
              role="switch"
              aria-checked={!!desktopAllowed}
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  if (
                    !desktopAllowed &&
                    !(await confirmAction(
                      translate(
                        "允许{0}查看本机各显示器的完整画面，并使用鼠标和键盘操作各应用？",
                        "Allow {0} to view this computer’s displays and control its mouse and keyboard?",
                        target,
                      ),
                      { title: controlLabel, confirmText: controlLabel },
                    ))
                  )
                    return;
                  await setPermission(!desktopAllowed);
                })
              }
            >
              {controlLabel}
              <span className={`toggle ${desktopAllowed ? "on" : ""}`} aria-hidden="true">
                <span />
              </span>
            </Button>
            <Button
              className="secondary"
              disabled={busy}
              onClick={() => void perform(online || connecting ? disconnect : reconnect)}
            >
              {online || connecting
                ? translate("断开本次连接", "Disconnect this connection")
                : translate("重新连接", "Reconnect")}
            </Button>
          </>
        )}
        <Button
          className="secondary"
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              if (
                !revokePending &&
                !(await confirmAction(
                  translate(
                    "永久解除与{0}的配对？旧配对码将失效。",
                    "Permanently unpair from {0}? The old pairing code will expire.",
                    target,
                  ),
                  {
                    title: translate("永久解除配对", "Un pairing permanently"),
                    confirmText: translate("永久解除配对", "Un pairing permanently"),
                    danger: true,
                  },
                ))
              )
                return;
              await revoke();
            })
          }
        >
          {revokePending
            ? translate("重试解除配对", "Retry un pairing")
            : translate("永久解除配对", "Un pairing permanently")}
        </Button>
        {!revokePending && rename && (
          <Menu
            label={translate("更多操作：{0}", "More actions: {0}", name)}
            items={[{ label: translate("重命名", "Rename"), disabled: busy, onSelect: rename }]}
          />
        )}
      </div>
      {revokePending && (
        <p className="device-row-feedback">
          {translate(
            "设备访问已暂停，联网后可重试撤销。",
            "Device access has been paused. Retry after connecting.",
          )}
        </p>
      )}
    </article>
  );
}
