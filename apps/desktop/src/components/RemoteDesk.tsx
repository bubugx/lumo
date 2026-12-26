import { t as translate } from "../lib/i18n";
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
        aria-label={translate("发送到电脑的文字", "RemoteDesk Text sent to the computer")}
        placeholder={translate("发送到电脑的文字", "RemoteDesk Text sent to the computer")}
        value={text}
        maxLength={256}
        autoComplete="off"
        spellCheck={false}
        readOnly={busy}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="remote-player-control" disabled={busy || !text}>
        {translate("发送文字", "Send Text")}
      </button>
      <Menu
        trigger={
          <button type="button" className="remote-player-control" disabled={busy}>
            {translate("常用按键", "Common Key Press")}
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
  returnLabel = translate("返回设备", "Return Device"),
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
        return Promise.reject(
          Error(translate("当前远程连接已变化", "Current remote connection has changed")),
        );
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
  const connected = online && !secureInput && (frame ? !stale : !error);
  const status = !online
    ? translate("连接恢复中", "Reconnecting")
    : secureInput
      ? translate("安全输入保护中", "Secure input is active")
      : !frame && error
        ? translate("画面中断", "Screen connection interrupted")
        : frame && stale
          ? translate("等待画面更新", "Waiting for a screen update")
          : translate("已连接", "Connected");
  const displays = frame?.displays ?? [];
  const currentDisplay = displays.findIndex(({ id }) => id === frame?.displayId);
  const ratio = frame ? frame.width / frame.height : 16 / 9;
  const scale = zoom ? 1.65 : 1;
  const imageWidth = `calc(${scale} * min(100cqw - 32px, (100cqh - 32px) * ${ratio}))`;
  return (
    <section className="remote-player-screen" aria-label={translate("远程桌面", "Remote desktop")}>
      <header className="remote-player-heading">
        <button type="button" className="remote-player-control" onClick={onClose} autoFocus>
          <ArrowLeft size={17} aria-hidden="true" />
          <span>{returnLabel}</span>
        </button>
        <span className="remote-player-rule" aria-hidden="true" />
        <h2>
          {device.name}
          {translate(" · 远程桌面", " · Remote desktop")}
        </h2>
        {frame && (
          <span className="remote-player-status remote-player-keys">
            <span>
              {translate("点击画面启用键盘", "Click the desktop to enable keyboard input")}
            </span>
            <span>{translate("键盘控制中 · Esc 退出", "Keyboard enabled · Esc to exit")}</span>
          </span>
        )}
        <span className={`remote-player-status${connected ? " online" : ""}`} role="status">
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
              ? translate(
                  "被控 Mac 结束安全输入后，桌面会自动恢复。",
                  "When Mac's safe input is over, the desktop will be automatically restored.",
                )
              : error ||
                (playing
                  ? translate("正在连接电脑桌面…", "Connecting to remote desktop…")
                  : translate("画面已暂停", "The scene has been suspended."))}
          </div>
        )}
      </div>
      <footer className="remote-player-bar" aria-label={translate("远程操作", "Remote operation")}>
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
            <span>
              {playing
                ? translate("暂停画面", "Pause Image")
                : translate("查看画面", "View Images")}
            </span>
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
            <span>
              {zoom ? translate("适应屏幕", "Fit to Screen") : translate("放大", "Zoom In")}
            </span>
          </button>
          {displays.length > 1 && currentDisplay >= 0 && (
            <Menu
              label={translate("切换显示器", "Toggle monitor")}
              trigger={
                <button
                  type="button"
                  className="remote-player-control"
                  aria-label={translate("切换显示器", "Toggle monitor")}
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
          <span>{translate("断开连接", "Disconnect")}</span>
        </button>
      </footer>
    </section>
  );
}
