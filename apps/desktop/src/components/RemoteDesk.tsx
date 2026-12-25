import { useCallback, useState } from "react";
import { Input as UiInput } from "@lumo/ui";
import { displayName, useRemoteWindow } from "@lumo/ui/remote-window";
import {
  canControlDesktop,
  positionedScrollCapability,
  remoteScreenTimeout,
  screenKeys,
  type SavedDevice,
} from "@lumo/protocol/remote-types";
import { ArrowLeft, Minimize, Monitor, Pause, Play, Unplug, ZoomIn } from "lucide-react";
import { devices } from "../lib/devices";
import { useComputerConnection } from "../lib/computer-workspace";
import { DesktopScreen } from "./DesktopScreen";
import { Menu } from "./Select";
import "../devices.less";

type ScreenInput = ReturnType<typeof useRemoteWindow>["input"];

function ScreenKeyboard({ input, busy }: { input: ScreenInput; busy: boolean }) {
  const [text, setText] = useState("");
  return (
    <form
      className="remote-player-keyboard"
      onSubmit={async (event) => {
        event.preventDefault();
        if (text && (await input({ kind: "text", text }))) setText("");
      }}
    >
      <UiInput
        aria-label="发送到电脑的文字"
        placeholder="发送到电脑的文字"
        value={text}
        maxLength={256}
        autoComplete="off"
        spellCheck={false}
        readOnly={busy}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="remote-player-control" disabled={busy || !text}>
        发送文字
      </button>
      <Menu
        trigger={
          <button type="button" className="remote-player-control" disabled={busy}>
            常用按键
          </button>
        }
        items={(Object.keys(screenKeys) as (keyof typeof screenKeys)[]).map((key) => ({
          label: screenKeys[key],
          onSelect: () => void input({ kind: "key", key }),
        }))}
      />
    </form>
  );
}

export function RemoteDesk({
  device,
  onClose,
  onDisconnect,
  returnLabel = "返回设备",
}: {
  device: SavedDevice;
  onClose: () => void;
  onDisconnect: () => void;
  returnLabel?: string;
}) {
  const [attempt, setAttempt] = useState<number | undefined>(0);
  const [zoom, setZoom] = useState(false);
  const connection = useComputerConnection(device.id);
  const epoch = connection?.connectionEpoch;
  const online = canControlDesktop(connection);
  const request = useCallback(
    (method: string, args?: Record<string, unknown>) => {
      const connection = devices.snapshotFor(device.id);
      if (
        connection?.connectionEpoch !== epoch ||
        (method !== "remote_screen_close" && !canControlDesktop(connection))
      )
        return Promise.reject(Error("当前远程连接已变化"));
      return devices.requestToDevice(device.id, method, args, remoteScreenTimeout(method));
    },
    [device.id, epoch],
  );
  const { frame, error, busy, stale, secureInput, input, onFrameError, selectDisplay } =
    useRemoteWindow(attempt !== undefined ? `${device.id}:${attempt}` : undefined, request, {
      online,
      positionedScroll: connection?.snapshot.capabilities?.includes(positionedScrollCapability),
    });
  const playing = attempt !== undefined && (!!frame || !error);
  const live = online && !stale;
  const status = !online
    ? "连接恢复中"
    : secureInput
      ? "安全输入保护中"
      : !frame && error
        ? "画面中断"
        : frame && stale
          ? "等待画面更新"
          : "已连接";
  const displays = frame?.displays ?? [];
  const currentDisplay = displays.findIndex(({ id }) => id === frame?.displayId);
  const ratio = frame ? frame.width / frame.height : 16 / 9;
  const scale = zoom ? 1.65 : 1;
  const imageWidth = `calc(${scale} * min(100cqw - 32px, (100cqh - 32px) * ${ratio}))`;
  return (
    <section className="remote-player-screen" aria-label="远程桌面">
      <header className="remote-player-heading">
        <button type="button" className="remote-player-control" onClick={onClose} autoFocus>
          <ArrowLeft size={17} aria-hidden="true" />
          <span>{returnLabel}</span>
        </button>
        <span className="remote-player-rule" aria-hidden="true" />
        <h2>{device.name} · 远程桌面</h2>
        {frame && (
          <span className="remote-player-status remote-player-keys">
            <span>点击画面启用键盘</span>
            <span>键盘控制中 · Esc 退出</span>
          </span>
        )}
        <span
          className={`remote-player-status${status === "已连接" ? " online" : ""}`}
          role="status"
        >
          <i aria-hidden="true" />
          {status}
        </span>
      </header>
      <div className="remote-player-stage" aria-busy={busy}>
        {frame?.image ? (
          <div className="remote-player-viewport">
            <DesktopScreen
              key={`${frame.id}:${frame.displayId ?? ""}`}
              frame={frame}
              input={input}
              onFrameError={onFrameError}
              width={imageWidth}
              error={error}
              live={live}
            />
          </div>
        ) : (
          <div className="remote-player-placeholder" role={error ? "alert" : "status"}>
            {secureInput
              ? "被控 Mac 结束安全输入后，桌面会自动恢复。"
              : error || (playing ? "正在连接电脑桌面…" : "画面已暂停")}
          </div>
        )}
      </div>
      <footer className="remote-player-bar" aria-label="远程操作">
        <div className="remote-player-tools">
          <button
            type="button"
            className="remote-player-control"
            onClick={() => setAttempt(playing ? undefined : (attempt ?? 0) + 1)}
          >
            {playing ? (
              <Pause size={17} aria-hidden="true" />
            ) : (
              <Play size={17} aria-hidden="true" />
            )}
            <span>{playing ? "暂停画面" : "查看画面"}</span>
          </button>
          <button
            type="button"
            className="remote-player-control"
            disabled={!frame}
            onClick={() => setZoom(!zoom)}
          >
            {zoom ? (
              <Minimize size={17} aria-hidden="true" />
            ) : (
              <ZoomIn size={17} aria-hidden="true" />
            )}
            <span>{zoom ? "适应屏幕" : "放大"}</span>
          </button>
          {displays.length > 1 && currentDisplay >= 0 && (
            <Menu
              label="切换显示器"
              trigger={
                <button
                  type="button"
                  className="remote-player-control"
                  aria-label="切换显示器"
                  disabled={!live || busy}
                >
                  <Monitor size={17} aria-hidden="true" />
                  <span>{displayName(currentDisplay, displays[currentDisplay].primary)}</span>
                </button>
              }
              items={displays.map(({ id, primary }, index) => ({
                label: displayName(index, primary),
                disabled: id === frame?.displayId,
                onSelect: () => {
                  setZoom(false);
                  selectDisplay(id);
                },
              }))}
            />
          )}
        </div>
        {frame && <ScreenKeyboard input={input} busy={busy || !live} />}
        <button
          type="button"
          className="remote-player-control remote-player-disconnect"
          onClick={onDisconnect}
        >
          <Unplug size={17} aria-hidden="true" />
          <span>断开连接</span>
        </button>
      </footer>
    </section>
  );
}
