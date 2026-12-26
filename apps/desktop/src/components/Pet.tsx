import { t as translate } from "../lib/i18n";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useState, useEffect, useRef, type CSSProperties } from "react";
import { listen, emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { X, ArrowUpRight, Minus, Plus } from "lucide-react";
import { desktop, call } from "../lib/bridge";
import type { CompanionState } from "../lib/companion-motion";
import { Companion } from "./Companion";
type Task = { id: string; title: string; status: CompanionState };
type PetState = {
  status: CompanionState;
  animationStatus?: CompanionState;
  animationUntil?: number;
  count: number;
  title: string;
  sessionId?: string;
  tasks: Task[];
};
const MIN_SIZE = 160,
  MAX_SIZE = 320,
  DEFAULT_SIZE = 220;
const clamp = (n: number) => Math.max(MIN_SIZE, Math.min(MAX_SIZE, n));
export function Pet() {
  const [state, setState] = useState<PetState>({
    status: "idle",
    count: 0,
    title: translate("Lumo 陪着你", "Lumo is by your side"),
    tasks: [],
  });
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [sizeControls, setSizeControls] = useState(false);
  const [size, setSize] = useState(() => {
    const saved = Number(localStorage.getItem("lumo.pet.size"));
    return Number.isFinite(saved) && saved > 0 ? clamp(saved) : DEFAULT_SIZE;
  });
  const start = useRef<{ x: number; y: number } | null>(null);
  const taskList = useRef<HTMLDivElement>(null);
  const resizeStart = useRef<{
    x: number;
    y: number;
    size: number;
    moved: boolean;
  } | null>(null);
  const resizeQueue = useRef<{ desired: [number, number]; running: boolean }>({
    desired: [0, 0],
    running: false,
  });
  const tasks = state.tasks;
  const count = tasks.length;
  // Reserve space once per gesture. The WebGL surface stays at a fixed size;
  // only its CSS transform changes until the pointer is released.
  const windowSize = resizing ? MAX_SIZE : size;
  useEffect(() => {
    document.body.classList.add("pet-body");
    let alive = true,
      unlisten: (() => void) | undefined;
    if (desktop)
      void listen<PetState>("companion-status", (e) => {
        if (alive) setState({ ...e.payload, tasks: e.payload.tasks || [] });
      }).then((fn) => {
        if (!alive) {
          fn();
          return;
        }
        unlisten = fn;
        void emit("pet-ready");
      });
    return () => {
      alive = false;
      unlisten?.();
      document.body.classList.remove("pet-body");
    };
  }, []);
  useEffect(() => {
    if (!state.animationUntil) return;
    const timer = setTimeout(
      () =>
        setState((s) =>
          s.animationUntil === state.animationUntil
            ? { ...s, status: "idle", animationStatus: "idle", animationUntil: undefined }
            : s,
        ),
      Math.max(0, state.animationUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [state.animationUntil]);
  useEffect(() => {
    if (!count) setExpanded(false);
  }, [count]);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let off: (() => void) | undefined;
    void listen(
      "pet-dismiss-overlays",
      () => {
        setExpanded(false);
        setSizeControls(false);
      },
      { target: "pet" },
    ).then((fn) => {
      if (disposed) fn();
      else off = fn;
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, []);
  useEffect(() => {
    if (!desktop) return;
    void call("watch_pet_overlay", { open: expanded || sizeControls });
    return () => {
      void call("watch_pet_overlay", { open: false });
    };
  }, [expanded, sizeControls]);
  useEffect(() => {
    if (!expanded && !sizeControls) return;
    const close = () => {
      setExpanded(false);
      setSizeControls(false);
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (
        !taskList.current?.contains(target) &&
        !target.closest(".pet-progress-button, .pet-size-controls, .pet-resize")
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", close);
    let disposed = false;
    let off: (() => void) | undefined;
    if (desktop)
      void getCurrentWindow()
        .onFocusChanged(({ payload }) => {
          if (!payload) close();
        })
        .then((fn) => {
          if (disposed) fn();
          else off = fn;
        });
    return () => {
      disposed = true;
      off?.();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("blur", close);
    };
  }, [expanded, sizeControls]);
  useEffect(() => {
    if (resizing) return;
    localStorage.setItem("lumo.pet.size", String(size));
  }, [size, resizing]);
  useEffect(() => {
    if (!desktop) return;
    const queue = resizeQueue.current;
    queue.desired = [
      Math.max(Math.round(windowSize * 1.08 + 16), expanded ? 310 : 0),
      windowSize + 40 + (expanded ? 202 : 0),
    ];
    if (queue.running) return;
    queue.running = true;
    void (async () => {
      try {
        let applied: [number, number];
        do {
          applied = queue.desired;
          await getCurrentWindow().setSize(new LogicalSize(...applied));
        } while (applied !== queue.desired);
      } catch (error) {
        console.error("Unable to resize companion window", error);
      } finally {
        queue.running = false;
      }
    })();
  }, [expanded, windowSize]);
  const open = (id?: string) => {
    void emit("pet-open-session", id || state.sessionId || "");
    void call("focus_main");
    setExpanded(false);
  };
  const labels: Record<string, string> = {
    thinking: translate("执行中", "Running"),
    approval: translate("待确认", "Awaiting confirmation"),
    completed: translate("已完成", "Done"),
    error: translate("执行失败", "Execution Failed"),
    cancelled: translate("已停止", "Stopped"),
    idle: translate("待执行", "Ready to run"),
    queued: translate("排队中", "Queue"),
    paused: translate("已暂停", "Execution Paused"),
    stopping: translate("停止中", "Stopping"),
    running: translate("执行中", "Running"),
  };
  return (
    <div
      className={`desktop-pet ${expanded ? "tasks-expanded" : ""} ${resizing ? "is-resizing" : ""}`}
      style={
        {
          "--pet-size": `${size}px`,
          "--pet-scale": size / MAX_SIZE,
        } as CSSProperties
      }
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="pet-character">
        <UiButton
          type="button"
          className="pet-hide"
          title={translate("隐藏 Lumo", "Hide Lumo")}
          onClick={() => {
            if (desktop) void call("hide_pet").catch(console.error);
          }}
        >
          <X size={12} />
        </UiButton>
        <UiButton
          type="button"
          className="pet-resize"
          title={translate("调整宠物大小 · 拖动或点击", "Pet Adjust pet size · Drag or click")}
          aria-label={translate("调整宠物大小", "Adjust pet size")}
          aria-expanded={sizeControls}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            resizeStart.current = {
              x: e.screenX,
              y: e.screenY,
              size,
              moved: false,
            };
            setResizing(true);
            setExpanded(false);
          }}
          onPointerMove={(e) => {
            const r = resizeStart.current;
            if (!r) return;
            const delta = (e.screenX - r.x + (e.screenY - r.y)) / 2;
            if (Math.abs(delta) > 3) {
              r.moved = true;
              setSize(clamp(Math.round(r.size + delta)));
            }
          }}
          onPointerUp={(e) => {
            const r = resizeStart.current;
            resizeStart.current = null;
            setResizing(false);
            e.currentTarget.releasePointerCapture(e.pointerId);
            if (r && !r.moved) setSizeControls((v) => !v);
          }}
          onLostPointerCapture={() => {
            resizeStart.current = null;
            setResizing(false);
          }}
          onPointerCancel={() => {
            resizeStart.current = null;
            setResizing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setSizeControls((v) => !v);
            }
          }}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 5l10 10M15 8v7H8" />
          </svg>
        </UiButton>
        {sizeControls && (
          <div className="pet-size-controls">
            <UiButton
              type="button"
              aria-label={translate("缩小宠物", "Shrink pets.")}
              disabled={size <= MIN_SIZE}
              onClick={() => setSize((n) => clamp(n - 20))}
            >
              <Minus size={13} />
            </UiButton>
            <UiInput
              type="range"
              aria-label={translate("宠物尺寸", "Pet size")}
              min={MIN_SIZE}
              max={MAX_SIZE}
              step={10}
              value={size}
              onPointerDown={() => setResizing(true)}
              onPointerUp={() => setResizing(false)}
              onPointerCancel={() => setResizing(false)}
              onBlur={() => setResizing(false)}
              onChange={(e) => setSize(clamp(Number(e.target.value)))}
            />
            <UiButton
              type="button"
              aria-label={translate("放大宠物", "Zoom in on pets.")}
              disabled={size >= MAX_SIZE}
              onClick={() => setSize((n) => clamp(n + 20))}
            >
              <Plus size={13} />
            </UiButton>
          </div>
        )}
        <div
          className="pet-drag-area"
          onPointerDown={(e) => {
            if (e.button === 0) {
              e.preventDefault();
              start.current = { x: e.clientX, y: e.clientY };
            }
          }}
          onPointerMove={(e) => {
            if (
              start.current &&
              desktop &&
              e.buttons === 1 &&
              Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 5
            ) {
              start.current = null;
              setDragging(true);
              void getCurrentWindow()
                .startDragging()
                .finally(() => setDragging(false));
            }
          }}
          onPointerUp={() => {
            start.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            start.current = null;
            setDragging(false);
          }}
          onDoubleClick={() => open()}
        >
          <div className="pet-render-surface" data-state={state.animationStatus || state.status}>
            <Companion status={state.animationStatus || state.status} dragging={dragging} />
          </div>
        </div>
        {count > 0 && (
          <UiButton
            type="button"
            className={`pet-progress-button ${state.status}`}
            aria-label={translate(
              "{0} 个进行中任务，{1}任务列表",
              "Pet {0} in-progress tasks, {1} task list",
              count,
              expanded ? translate("收起", "Collapse") : translate("展开", "Expand"),
            )}
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((v) => !v);
              setSizeControls(false);
            }}
          >
            <span className="pet-progress-track">
              <i />
            </span>
            <span className="pet-task-count">
              <svg viewBox="0 0 30 30" aria-hidden="true">
                <circle className="count-ring-track" cx="15" cy="15" r="13" />
                <circle className="count-ring-value" cx="15" cy="15" r="13" />
              </svg>
              <span>{count}</span>
            </span>
          </UiButton>
        )}
      </div>
      {expanded && count > 0 && (
        <div className="pet-task-list" ref={taskList}>
          <header>
            {translate("任务 ", "Tasks ")}
            <span>
              {count}
              {translate(" 个进行中", " Ongoing")}
            </span>
            <UiButton
              type="button"
              className="icon-button"
              title={translate("收起任务列表", "Collapse task list")}
              onClick={() => setExpanded(false)}
            >
              <X size={12} />
            </UiButton>
          </header>
          <div>
            {tasks.map((t) => (
              <UiButton
                type="button"
                key={t.id}
                className={`pet-task-row ${t.status}`}
                onClick={() => open(t.id)}
              >
                <i />
                <span>
                  {t.title}
                  <small>{labels[t.status]}</small>
                </span>
                <ArrowUpRight size={12} />
              </UiButton>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
