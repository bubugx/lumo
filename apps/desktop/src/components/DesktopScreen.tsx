import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { RemoteWindowFrame, RemoteScreenInput } from "@lumo/protocol/remote-types";

type Submit = (action: RemoteScreenInput) => Promise<boolean>;
type Point = { x: number; y: number; submit: Submit };

function keyboardAction(key: string): RemoteScreenInput | undefined {
  switch (key) {
    case "Enter":
    case "Backspace":
    case "Tab":
    case "ArrowUp":
    case "ArrowDown":
    case "ArrowLeft":
    case "ArrowRight":
      return { kind: "key", key };
    default:
      if (/^[^\p{Cc}\p{Cs}]$/u.test(key)) return { kind: "text", text: key };
  }
}

function relativePoint(
  event: PointerEvent<HTMLImageElement>,
  rect = event.currentTarget.getBoundingClientRect(),
) {
  return {
    x: (event.clientX - rect.left) / rect.width,
    y: (event.clientY - rect.top) / rect.height,
  };
}

export function DesktopScreen({
  frame,
  input,
  width,
  error,
  live,
  onFrameError,
}: {
  frame: RemoteWindowFrame;
  input: Submit;
  width: string;
  error?: string;
  live: boolean;
  onFrameError: (frame: RemoteWindowFrame) => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const down = useRef<(Point & { id: number; rect: DOMRect }) | null>(null);
  const pending = useRef<(Point & { timer: number }) | null>(null);
  const hover = useRef<number | undefined>(undefined);
  const wheelMotion = useRef({ delta: 0, at: 0 });
  const queue = useRef<{ action: RemoteScreenInput; at: number; submit?: Submit }[]>([]);
  const sending = useRef<RemoteScreenInput["kind"] | undefined>(undefined);
  const latest = useRef(input);
  const [interrupted, setInterrupted] = useState(false);
  useLayoutEffect(() => {
    latest.current = input;
  }, [input]);
  const cancelClick = () => {
    clearTimeout(pending.current?.timer);
    pending.current = null;
  };
  const reset = () => {
    queue.current = [];
    down.current = null;
    cancelClick();
    clearTimeout(hover.current);
    wheelMotion.current = { delta: 0, at: 0 };
  };
  const stop = () => {
    reset();
    image.current?.blur();
  };
  useLayoutEffect(() => {
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("blur", stop);
      reset();
    };
  }, []);
  useLayoutEffect(() => {
    if (!live) stop();
  }, [live]);
  const interrupt = () => {
    stop();
    setInterrupted(true);
  };
  const send = async (action: RemoteScreenInput, submit?: Submit) => {
    if (sending.current && action.kind === "move") return;
    if (queue.current.length >= 128) return interrupt();
    queue.current.push({ action, at: performance.now(), submit });
    if (sending.current) return;
    try {
      while (queue.current.length) {
        const batch = queue.current;
        const { action, at, submit } = batch.shift()!;
        sending.current = action.kind;
        if (performance.now() - at > 1500) return interrupt();
        if (
          (action.kind === "key" || action.kind === "text") &&
          document.activeElement !== image.current
        )
          return reset();
        if (action.kind === "text") {
          while (batch[0]?.action.kind === "text") {
            action.text += batch[0].action.text;
            batch.shift();
          }
        }
        // A pointer action belongs to the frame the user saw at pointer-down.
        if (!(await (submit ?? latest.current)(action)) && batch === queue.current)
          return interrupt();
        // The host requires at least 25 ms between consecutive actions.
        await new Promise((resolve) => window.setTimeout(resolve, 32));
      }
    } finally {
      sending.current = undefined;
    }
  };
  const click = () => {
    if (!pending.current) return;
    const { x, y, submit } = pending.current;
    cancelClick();
    void send({ kind: "click", x, y }, submit);
  };
  useEffect(() => {
    const target = image.current!;
    const wheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.shiftKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      )
        return;
      event.preventDefault();
      if (!live || (sending.current && sending.current !== "move") || queue.current.length) return;
      clearTimeout(hover.current);
      const motion = wheelMotion.current;
      const amount =
        event.deltaMode === 1
          ? event.deltaY
          : event.deltaMode === 2
            ? event.deltaY * 8
            : event.deltaY / 40;
      const now = performance.now();
      if (now - motion.at > 200 || Math.sign(motion.delta) !== Math.sign(amount)) motion.delta = 0;
      motion.at = now;
      motion.delta += amount;
      const steps = Math.trunc(motion.delta);
      motion.delta -= steps;
      if (!steps) return;
      const rect = target.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1)
        void latest.current({ kind: "scroll", delta: Math.max(-10, Math.min(10, -steps)), x, y });
    };
    target.addEventListener("wheel", wheel, { passive: false });
    return () => target.removeEventListener("wheel", wheel);
  }, [live]);
  return (
    <>
      <img
        ref={image}
        src={frame.image}
        onError={({ currentTarget }) => {
          if (currentTarget.complete && !currentTarget.naturalWidth) onFrameError(frame);
        }}
        alt="远程电脑桌面"
        width={frame.width}
        height={frame.height}
        style={{ width, touchAction: "none", userSelect: "none" }}
        draggable={false}
        tabIndex={live ? 0 : -1}
        title="键盘输入将发往远程电脑，按 Esc 退出"
        onFocus={(event) => {
          if (live) setInterrupted(false);
          else event.currentTarget.blur();
        }}
        onBlur={reset}
        onKeyDown={(event) => {
          if (
            document.activeElement !== event.currentTarget ||
            event.defaultPrevented ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
            return;
          }
          if (!live) return;
          const action = keyboardAction(event.key);
          if (!action || (event.shiftKey && action.kind === "key")) return;
          event.preventDefault();
          clearTimeout(hover.current);
          click();
          void send(action);
        }}
        onContextMenu={(event) => event.preventDefault()}
        onPointerMove={(event) => {
          clearTimeout(hover.current);
          if (!live || event.buttons || pending.current || event.pointerType !== "mouse") return;
          const point = relativePoint(event);
          hover.current = window.setTimeout(
            () => void send({ kind: "move", ...point }, input),
            160,
          );
        }}
        onPointerLeave={() => clearTimeout(hover.current)}
        onPointerDown={(event) => {
          clearTimeout(hover.current);
          if (!live || !event.isPrimary || (event.button !== 0 && event.button !== 2)) return;
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          const rect = event.currentTarget.getBoundingClientRect();
          down.current = {
            id: event.pointerId,
            ...relativePoint(event, rect),
            submit: input,
            rect,
          };
        }}
        onPointerCancel={() => {
          down.current = null;
        }}
        onPointerUp={(event) => {
          const start = down.current;
          if (!start || start.id !== event.pointerId) return;
          down.current = null;
          const rect = event.currentTarget.getBoundingClientRect();
          if (
            rect.width !== start.rect.width ||
            rect.height !== start.rect.height ||
            rect.left !== start.rect.left ||
            rect.top !== start.rect.top
          )
            return interrupt();
          const { x, y } = relativePoint(event, rect);
          if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
          const distance = (from: { x: number; y: number }) =>
            Math.hypot((from.x - x) * rect.width, (from.y - y) * rect.height);
          const right = event.button === 2 || event.ctrlKey;
          const drag = distance(start) > 4;
          if (!right && !drag && pending.current && distance(pending.current) <= 6) {
            const { submit } = pending.current;
            cancelClick();
            void send({ kind: "double", x, y }, submit);
            return;
          }
          click();
          if (right) void send({ kind: "right", x, y }, start.submit);
          else if (drag)
            void send({ kind: "drag", x: start.x, y: start.y, toX: x, toY: y }, start.submit);
          else {
            pending.current = {
              x,
              y,
              submit: start.submit,
              timer: window.setTimeout(click, 240),
            };
          }
        }}
      />
      {(error || interrupted) && (
        <p className="remote-player-error" role="alert">
          {error || "输入已中断，请核对画面后重新点击"}
        </p>
      )}
    </>
  );
}
