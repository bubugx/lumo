import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ArrowUp, History, Keyboard, Mic, Square, X } from "lucide-react";
import { Button, Input } from "@lumo/ui";
import { call, errorText } from "../lib/bridge";
import { voiceHelp } from "../lib/voice-help";
import type { SkydiveWindowAction, SkydiveWindowState } from "../lib/skydive-window";
import { SkydiveMark } from "./SkydiveMark";
import "../skydive-dock.less";

const initial: SkydiveWindowState = {
  active: false,
  phase: "starting",
  text: "",
  level: 0,
  execution: { label: "" },
  running: false,
};

export function SkydiveWindow() {
  const [state, setState] = useState(initial);
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState<string>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const pointer = useRef<{ x: number; y: number }>(undefined);
  const dragging = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const editing = draft !== undefined;
  const recording = ["starting", "listening", "processing"].includes(state.phase);
  const voice = state.error ? voiceHelp(state.error) : undefined;
  const issue = state.execution.issue;

  const act = async (action: SkydiveWindowAction) => {
    setError("");
    try {
      await call("skydive_window_action", { action });
      return true;
    } catch (failure) {
      setError(errorText(failure));
      return false;
    }
  };

  useEffect(() => {
    const window = getCurrentWindow();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscriptions = [
      listen<SkydiveWindowState>("skydive-window-state", ({ payload }) => {
        setState(payload);
        if (!payload.active) {
          setDraft(undefined);
          setMenu(false);
          setError("");
        }
      }),
      window.onMoved(() => {
        clearTimeout(timer);
        timer = setTimeout(() => void call("skydive_window_save_position").catch(() => {}), 180);
      }),
      window.onFocusChanged(({ payload }) => {
        if (!payload) setMenu(false);
      }),
    ];
    void subscriptions[0]
      .then(() => !disposed && call("skydive_window_action", { action: { kind: "ready" } }))
      .catch((failure) => setError(errorText(failure)));
    return () => {
      disposed = true;
      subscriptions.forEach((p) => void p.then((off) => off()).catch(() => {}));
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true });
  }, [editing]);

  const edit = () => {
    if (editing) {
      field.current?.focus({ preventScroll: true });
      return;
    }
    if (recording) act({ kind: "pause" });
    setDraft(state.text);
  };
  const close = () => {
    setMenu(false);
    setDraft(undefined);
    act({ kind: "close" });
  };

  const listening =
    state.phase === "starting"
      ? "麦克风启动中"
      : state.phase === "processing"
        ? "正在确认转写"
        : "正在听写";
  const label =
    error ||
    voice?.title ||
    state.error ||
    (state.running
      ? state.execution.label
      : state.text ||
        (state.submitting ? "正在提交" : "") ||
        (state.phase === "processing" ? listening : state.execution.label) ||
        (recording ? listening : "已暂停"));

  if (!state.active && !error) return null;
  const resume = (
    <Button
      type="button"
      aria-label={state.text ? "编辑指令" : "开始听写"}
      onClick={state.text ? edit : () => act({ kind: "record" })}
    >
      {state.text ? (
        <Keyboard size={15} aria-hidden="true" />
      ) : (
        <Mic size={15} aria-hidden="true" />
      )}
    </Button>
  );
  return (
    <main
      className="skydive-cloud"
      aria-label="Skydive 指令面板"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || menu || sending || event.nativeEvent.isComposing) return;
        if (editing) {
          setDraft(undefined);
          trigger.current?.focus();
        } else close();
      }}
    >
      <Dropdown.Root
        open={menu}
        onOpenChange={(open) => {
          if (!open || !dragging.current) setMenu(open);
        }}
        modal={false}
      >
        <Dropdown.Trigger asChild onPointerDown={(event) => event.preventDefault()}>
          <Button
            ref={trigger}
            className="skydive-dock__orb"
            type="button"
            aria-label="打开 Skydive 菜单"
            onPointerDown={(event) => {
              dragging.current = false;
              if (event.button === 0) pointer.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerMove={(event) => {
              const start = pointer.current;
              if (!start || event.buttons !== 1) return;
              if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
              pointer.current = undefined;
              dragging.current = true;
              setMenu(false);
              void getCurrentWindow()
                .startDragging()
                .catch((failure) => setError(errorText(failure)));
            }}
            onPointerCancel={() => (pointer.current = undefined)}
            onPointerUp={() => (pointer.current = undefined)}
            onClick={(event) => {
              if (event.detail && !dragging.current) setMenu((open) => !open);
              dragging.current = false;
            }}
          >
            <SkydiveMark />
          </Button>
        </Dropdown.Trigger>
        <Dropdown.Content
          className="skydive-dock__menu"
          sideOffset={-74}
          side="top"
          avoidCollisions={false}
          aria-label="Skydive 操作"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const button = trigger.current;
            if (
              !field.current &&
              document.hasFocus() &&
              button?.getAttribute("aria-expanded") === "false"
            )
              button.focus({ preventScroll: true });
          }}
        >
          <Dropdown.Item
            className="skydive-dock__menu-item"
            aria-label="输入指令"
            title="输入指令"
            data-action="edit"
            onSelect={edit}
          >
            <Keyboard size={17} aria-hidden="true" />
          </Dropdown.Item>
          <Dropdown.Item
            className="skydive-dock__menu-item"
            aria-label="执行历史"
            title="执行历史"
            data-action="history"
            onSelect={() => act({ kind: "history" })}
          >
            <History size={17} aria-hidden="true" />
          </Dropdown.Item>
          <Dropdown.Item
            className="skydive-dock__menu-item"
            aria-label="停止执行"
            title="停止执行"
            data-action="stop"
            disabled={!state.running}
            onSelect={() => act({ kind: "stop" })}
          >
            <Square size={15} aria-hidden="true" />
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Root>
      <Button
        className="skydive-cloud__close"
        type="button"
        aria-label="收起 Skydive"
        title="收起 Skydive"
        onClick={close}
      >
        <X size={14} aria-hidden="true" />
      </Button>
      <form
        className="skydive-dock__capsule"
        data-editing={editing}
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft?.trim() || sending) return;
          setSending(true);
          void act({ kind: "send", text: draft }).then((sent) => {
            setSending(false);
            if (!sent) return;
            setDraft(undefined);
            trigger.current?.focus({ preventScroll: true });
          });
        }}
      >
        {editing ? (
          <>
            <Input
              ref={field}
              aria-label="Skydive 指令"
              autoComplete="off"
              placeholder="输入指令"
              value={draft}
              readOnly={sending}
              onChange={(event) => setDraft(event.currentTarget.value.slice(0, 16000))}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (event.nativeEvent.isComposing || event.keyCode === 229)
                )
                  event.preventDefault();
              }}
            />
            <Button type="submit" aria-label="发送指令" disabled={sending || !draft.trim()}>
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
          </>
        ) : (
          <>
            <span role="status" title={issue?.detail || voice?.description || state.error || label}>
              {label}
            </span>
            {voice || issue ? (
              <>
                <Button
                  type="button"
                  onClick={() => {
                    if (voice) act({ kind: "voice_settings", section: voice.section });
                    else if (issue?.permission)
                      act({ kind: "permission_settings", section: issue.permission });
                    else act({ kind: "history" });
                  }}
                >
                  {voice?.label || (issue?.permission ? "打开系统设置" : "查看历史")}
                </Button>
                {!voice && !recording && !state.running && resume}
              </>
            ) : state.error || (!recording && !state.running && !state.submitting) ? (
              resume
            ) : recording ? (
              <Button
                type="button"
                aria-label="暂停听写"
                title="暂停听写"
                onClick={() => act({ kind: "pause" })}
              >
                <Signal level={state.level} />
              </Button>
            ) : (
              <Signal />
            )}
          </>
        )}
      </form>
      {editing && error && (
        <span className="skydive-cloud__error" role="alert" title={error}>
          {error}
        </span>
      )}
    </main>
  );
}

function Signal({ level }: { level?: number }) {
  return (
    <span
      className="skydive-dock__signal"
      style={level === undefined ? undefined : { transform: `scaleY(${0.7 + level * 0.6})` }}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
