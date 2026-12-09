import { Button as UiButton } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { themeColors } from "../lib/theme";
import { cspDocument } from "../lib/csp-document";
export function TerminalPane({
  cwd,
  visible,
  terminalId,
  sessionId,
  closeOnUnmount = false,
}: {
  cwd: string;
  visible: boolean;
  terminalId: string;
  sessionId?: string;
  closeOnUnmount?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const terminal = useRef<XTerminal | null>(null);
  const opening = useRef<Promise<unknown> | undefined>(undefined);
  const shown = useRef(visible);
  shown.current = visible;
  const [exited,setExited] = useState(false);
  const [restart,setRestart] = useState(0);
  const notify = useHub((s) => s.notify);
  useEffect(() => {
    if (visible) terminal.current?.focus();
  }, [visible]);
  useEffect(() => () => {
    if (!closeOnUnmount || !opening.current) return;
    void opening.current.catch(() => {}).then(() => call("terminal_close", { id: terminalId }))
      .catch(error => notify(errorText(error)));
  }, [closeOnUnmount, terminalId, notify]);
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
    term.open(ref.current);
    terminal.current = term;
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
    let offState: (()=>void) | undefined;
    let cursor = 0;
    const queue: { offset: number; bytes: number[] }[] = [];
    const write = (data: { offset: number; bytes: number[] }) => {
      if (!opened) {
        queue.push(data);
        return;
      }
      const skip = Math.max(0, cursor - data.offset);
      if (skip < data.bytes.length)
        term.write(new Uint8Array(data.bytes.slice(skip)));
      cursor = Math.max(cursor, data.offset + data.bytes.length);
    };
    void (async () => {
      if (!desktop) {
        term.writeln("Lumo · 本机交互式终端\r\n请在桌面应用中连接真实 Shell。");
        return;
      }
      unlisten = await listen<{ id: string; offset: number; bytes: number[] }>(
        "terminal-output",
        (e) => {
          if (alive && e.payload.id === id) write(e.payload);
        },
      );
      offState = await listen<{id:string;running?:boolean}>("terminal-state", e=>{
        if(alive && e.payload.id===id && e.payload.running===false) {
          opened=false;setExited(true);term.options.disableStdin=true;term.options.cursorBlink=false;
        }
      });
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
          term.writeln("\r\n此终端进程已退出，请新建交互终端后输入。");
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
      unlisten?.();
      offState?.();
      term.dispose();
      terminal.current = null;
      // Closing the panel only detaches the view. Explicit tab close owns process disposal.
    };
  }, [cwd, notify, terminalId, sessionId, restart]);
  return <div className="terminal-pane"><div ref={ref} className="xterm-host" />{exited && <div className="terminal-exited"><span>进程已退出，执行输出已保留</span><UiButton className="secondary" onClick={()=>{void call("terminal_close",{id:terminalId}).then(()=>setRestart(value=>value+1)).catch(e=>notify(errorText(e)));}}>重新打开终端</UiButton></div>}</div>;
}
