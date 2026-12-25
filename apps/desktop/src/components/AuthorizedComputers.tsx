import { useEffect, useRef, useState } from "react";
import { Button, confirmAction } from "@lumo/ui";
import { Monitor } from "lucide-react";
import {
  authorizeComputerDesktop,
  listAuthorizedComputers,
  revokeAuthorizedComputer,
} from "../lib/pairing-delegation-runtime";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";

export function AuthorizedComputers() {
  const [items, setItems] = useState<Awaited<ReturnType<typeof listAuthorizedComputers>>>([]);
  const [busy, setBusy] = useState("");
  const pending = useRef(false);
  const refresh = () =>
    listAuthorizedComputers()
      .then(setItems)
      .catch((error) => useHub.getState().notify(errorText(error)));
  useEffect(() => {
    void refresh();
  }, []);
  const grantDesktop = async (channel: string, name: string) => {
    if (pending.current) return;
    pending.current = true;
    try {
      if (
        !(await confirmAction(
          `允许「${name}」查看本机各显示器的完整画面，并使用鼠标和键盘操作各应用？`,
          {
            title: "确认桌面配对",
            confirmText: "允许控制桌面",
          },
        ))
      )
        return;
      setBusy(channel);
      await authorizeComputerDesktop(channel);
      await refresh();
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setBusy("");
      pending.current = false;
    }
  };
  const revoke = async (channel: string, name: string) => {
    if (
      pending.current ||
      !(await confirmAction(`解除 ${name} 对这台电脑的访问？`, {
        title: "解除电脑授权",
        confirmText: "解除授权",
        danger: true,
      }))
    )
      return;
    pending.current = true;
    setBusy(channel);
    try {
      await revokeAuthorizedComputer(channel);
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      await refresh();
      setBusy("");
      pending.current = false;
    }
  };
  if (!items.length) return null;
  return (
    <section className="authorized-computers" aria-label="已授权访问此电脑的协作电脑">
      <div className="device-section-heading">
        <h3>已授权访问这台电脑</h3>
        <Button className="text-button" onClick={() => void refresh()}>
          刷新
        </Button>
      </div>
      <p className="device-muted">这些电脑通过手机核对后获得独立连接，可以分别解除。</p>
      {items.map((item) => (
        <article key={item.channel} className="authorized-computer-row">
          <Monitor size={17} aria-hidden="true" />
          <div>
            <strong>{item.name}</strong>
            <p className="device-pairing-fingerprint">{item.fingerprint}</p>
            {item.revokePending && <p role="status">本机已暂停，服务端撤销尚未确认，请重试。</p>}
          </div>
          {!item.revokePending && !item.desktopAuthorized && (
            <Button
              className="secondary"
              disabled={!!busy}
              onClick={() => void grantDesktop(item.channel, item.name)}
            >
              确认桌面配对
            </Button>
          )}
          <Button
            className="secondary"
            disabled={!!busy && busy !== item.channel}
            loading={busy === item.channel}
            onClick={() => void revoke(item.channel, item.name)}
          >
            {item.revokePending ? "重试撤销" : "解除授权"}
          </Button>
        </article>
      ))}
    </section>
  );
}
