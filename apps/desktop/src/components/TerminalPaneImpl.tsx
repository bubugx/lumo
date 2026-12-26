import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { themeColors } from "../lib/theme";
import { cspDocument } from "../lib/csp-document";
import * as Context from "@radix-ui/react-context-menu";
import { Copy, ClipboardPaste, Quote } from "lucide-react";
import { useScopeDismiss } from "../lib/overlay-scope";
import { uid } from "../lib/bridge";
import type { PluginDraft } from "../lib/plugin-composer";
export function TerminalPane({
  cwd,
  visible,
  terminalId,
  sessionId,
  closeOnUnmount = false,
  onTitle,
  onExit,
}: {
  cwd: string;
  visible: boolean;
  terminalId: string;
  sessionId?: string;
  closeOnUnmount?: boolean;
  onTitle?: (title: string) => void;
  onExit?: (success?: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const terminal = useRef<XTerminal | null>(null);
  const opening = useRef<Promise<unknown> | undefined>(undefined);
  const shown = useRef(visible);
  shown.current = visible;
  const [exited, setExited] = useState(false);
  const [restart, setRestart] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const titleChanged = useRef(onTitle);
  titleChanged.current = onTitle;
  const exitedCallback = useRef(onExit);
  exitedCallback.current = onExit;
  useScopeDismiss(() => setMenuOpen(false));
  const notify = useHub((s) => s.notify);
  const targetSession = sessionId || useHub.getState().activeSession;
  const canReference = !!targetSession && targetSession === useHub.getState().activeSession;
  const addSelection = () => {
    const state = useHub.getState();
    const target = sessionId || state.activeSession;
    if (
      !selection ||
      state.activeSession !== target ||
      !state.sessions.some((session) => session.id === target && !session.archivedAt)
    )
      return;
    const draft: PluginDraft = {
      sessionId: target,
      text: "",
      mode: "append",
      attachments: [],
      textReferences: [
        {
          id: uid(),
          sessionId: target,
          source: translate("终端 · {0}", "Terminal pane, {0} terminal.", cwd),
          text: translate("终端输出（{0}）\n\n{1}", "TerminalPaneImpl · Terminal output ({0})\n\n{1}", cwd, selection),
        },
      ],
    };
    window.dispatchEvent(new CustomEvent("lumo:compose", { detail: draft }));
  };
  useEffect(() => {
    if (visible) terminal.current?.focus();
  }, [visible]);
  useEffect(
    () => () => {
      if (!closeOnUnmount || !opening.current) return;
      void opening.current
        .catch(() => {})
        .then(() => call("terminal_close", { id: terminalId }))
        .catch((error) => notify(errorText(error)));
    },
    [closeOnUnmount, terminalId, notify],
  );
  useEffect(() => {
    if (!ref.current) return;
    let alive = true;
    let opened = false;
    setExited(false);
    const id = terminalId;
    const term = new XTerminal({
      documentOverride: cspDocument(document),
      fontFamily: '"SFMono-Regular", Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.5,
      cursorBlink: true,
      cursorStyle: "bar",
      cursorInactiveStyle: "outline",
      cursorWidth: 2,
      minimumContrastRatio: 7,
      allowTransparency: false,
      theme: themeColors(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    if (sessionId?.startsWith("account:")) {
      term.loadAddon(
        new WebLinksAddon((_event, url) => {
          void call("browser_external", { url }).catch((cause) => notify(errorText(cause)));
        }),
      );
    }
    term.open(ref.current);
    terminal.current = term;
    const title = term.onTitleChange((value) => titleChanged.current?.(value.slice(0, 120)));
    const syncTheme = () => {
      term.options.theme = themeColors();
      term.refresh(0, term.rows - 1);
    };
    window.addEventListener("lumo:theme-change", syncTheme);
    fit.fit();
    const sub = term.onData((data) => {
      if (opened)
        void call("terminal_write", { id, data }).catch((e) => {
          opened = false;
          term.options.disableStdin = true;
          term.options.cursorBlink = false;
          setExited(true);
          term.writeln(`\r\n${errorText(e)}`);
          notify(errorText(e));
        });
    });
    let unlisten: (() => void) | undefined;
    let offState: (() => void) | undefined;
    let cursor = 0;
    const queue: { offset: number; bytes: number[] }[] = [];
    let reportedExit = false;
    const reportExit = (success?: boolean) => {
      if (reportedExit) return;
      reportedExit = true;
      exitedCallback.current?.(success);
    };
    const write = (data: { offset: number; bytes: number[] }) => {
      if (!opened) {
        queue.push(data);
        return;
      }
      const skip = Math.max(0, cursor - data.offset);
      if (skip < data.bytes.length) term.write(new Uint8Array(data.bytes.slice(skip)));
      cursor = Math.max(cursor, data.offset + data.bytes.length);
    };
    void (async () => {
      if (!desktop) {
        term.writeln(
          translate(
            "Lumo · 本机交互式终端\r\n请在桌面应用中连接真实 Shell。",
            "Lumo · Local Interactive Terminal\r\nConnect to the real Shell in the desktop application.",
          ),
        );
        return;
      }
      unlisten = await listen<{ id: string; offset: number; bytes: number[] }>(
        "terminal-output",
        (e) => {
          if (alive && e.payload.id === id) write(e.payload);
        },
      );
      offState = await listen<{ id: string; running?: boolean; exitSuccess?: boolean }>(
        "terminal-state",
        (e) => {
          if (alive && e.payload.id === id && e.payload.running === false) {
            opened = false;
            setExited(true);
            term.options.disableStdin = true;
            term.options.cursorBlink = false;
            reportExit(e.payload.exitSuccess);
          }
        },
      );
      if (!alive) {
        unlisten?.();
        offState?.();
        return;
      }
      try {
        const pending = call<{
          bytes: number[];
          start: number;
          end: number;
          running: boolean;
          exitSuccess?: boolean;
        }>("terminal_open", { cwd, id, sessionId });
        opening.current = pending;
        const snapshot = await pending;
        if (!alive) return;
        term.write(new Uint8Array(snapshot.bytes));
        cursor = snapshot.end;
        opened = true;
        queue.forEach(write);
        if (!snapshot.running) {
          opened = false;
          term.options.disableStdin = true;
          term.options.cursorBlink = false;
          setExited(true);
          reportExit(snapshot.exitSuccess);
          if (!sessionId?.startsWith("account:"))
            term.writeln(
              translate(
                "\r\n此终端进程已退出，请新建交互终端后输入。",
                "Terminal pane: \r\nThe terminal process has exited. Please create a new interactive terminal and input.",
              ),
            );
        }
        fit.fit();
        await call("terminal_resize", { id, rows: term.rows, cols: term.cols });
        if (!alive) return;
        if (ref.current?.offsetParent && shown.current) term.focus();
      } catch (e) {
        if (alive) term.writeln(errorText(e));
      }
    })();
    const resize = new ResizeObserver(() => {
      try {
        if (!ref.current?.clientWidth || !ref.current?.clientHeight) return;
        fit.fit();
        if (opened)
          void call("terminal_resize", {
            id,
            rows: term.rows,
            cols: term.cols,
          }).catch(() => {});
      } catch {
        /* disposed */
      }
    });
    resize.observe(ref.current);
    return () => {
      alive = false;
      window.removeEventListener("lumo:theme-change", syncTheme);
      resize.disconnect();
      sub.dispose();
      title.dispose();
      unlisten?.();
      offState?.();
      term.dispose();
      terminal.current = null;
      // Closing the panel only detaches the view. Explicit tab close owns process disposal.
    };
  }, [cwd, notify, terminalId, sessionId, restart]);
  return (
    <Context.Root modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
      <Context.Trigger asChild>
        <div
          className="terminal-pane"
          onContextMenuCapture={() =>
            setSelection(terminal.current?.getSelection().slice(0, 50000) || "")
          }
        >
          <div ref={ref} className="xterm-host" />
          {exited && !sessionId?.startsWith("account:") && (
            <div className="terminal-exited">
              <span>
                {translate(
                  "进程已退出，执行输出已保留",
                  "TerminalPaneImpl · Process exited, execution output retained.",
                )}
              </span>
              <UiButton
                className="secondary"
                onClick={() => {
                  void call("terminal_close", { id: terminalId })
                    .then(() => setRestart((value) => value + 1))
                    .catch((e) => notify(errorText(e)));
                }}
              >
                {translate("重新打开终端", "Reopen terminal pane.")}
              </UiButton>
            </div>
          )}
        </div>
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className="menu-content"
          collisionPadding={10}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <Context.Item
            className="menu-item"
            disabled={!selection || !canReference}
            onSelect={addSelection}
          >
            <Quote size={14} />
            {translate("将所选内容添加到会话", "Add the selected content to the session in File Reference Menu.")}
          </Context.Item>
          <Context.Item
            className="menu-item"
            disabled={!selection}
            onSelect={() =>
              void navigator.clipboard
                .writeText(selection)
                .catch((error) => notify(errorText(error)))
            }
          >
            <Copy size={14} />
            {translate("复制所选内容", "Copy the selected content in File Reference Menu.")}
          </Context.Item>
          <Context.Item
            className="menu-item"
            disabled={exited}
            onSelect={() =>
              void navigator.clipboard
                .readText()
                .then((text) => {
                  terminal.current?.focus();
                  terminal.current?.paste(text);
                })
                .catch((error) => notify(errorText(error)))
            }
          >
            <ClipboardPaste size={14} />
            {translate("粘贴", "Paste")}
          </Context.Item>
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
