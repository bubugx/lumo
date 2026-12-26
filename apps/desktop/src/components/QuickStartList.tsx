import { Button as UiButton } from "@lumo/ui";
import { canAnimate } from "@lumo/ui/motion";
import { GripVertical, Plus } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { t } from "../lib/i18n";
import { quickStartLimit, type QuickStart } from "../lib/quick-starts";

type Row = { button: HTMLButtonElement; top: number; height: number };
type Drag = {
  pointer: number;
  startX: number;
  startY: number;
  y: number;
  scrollTop: number;
  rows: Row[];
  from: number;
  to: number;
  started: boolean;
};

const reorderAnimationId = "quick-start-reorder";
const stopReorderAnimation = (button: HTMLButtonElement) =>
  button
    .getAnimations()
    .find((animation) => animation.id === reorderAnimationId)
    ?.cancel();

export function QuickStartList({
  items,
  selected,
  onSelect,
  onAdd,
  onReorder,
}: {
  items: QuickStart[];
  selected: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onReorder: (from: number, to: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const suppressClick = useRef(false);
  const [announcement, announce] = useState("");
  const rows = () =>
    Array.from(list.current!.querySelectorAll<HTMLButtonElement>(".quick-start-row"));

  const settle = (buttons: HTMLButtonElement[], commit: () => void) => {
    const scroller = list.current!;
    const animate = canAnimate();
    // Commit the DOM order before animating from each row's current visual position.
    const before = animate ? buttons.map((button) => button.getBoundingClientRect().top) : [];
    scroller.setAttribute("data-settling", "");
    for (const button of buttons) {
      stopReorderAnimation(button);
      delete button.dataset.dragging;
      button.style.removeProperty("transform");
    }
    commit();
    const after = animate ? buttons.map((button) => button.getBoundingClientRect().top) : [];
    scroller.removeAttribute("data-settling");
    if (animate)
      buttons.forEach((button, index) => {
        const delta = before[index] - after[index];
        if (Math.abs(delta) < 1) return;
        const animation = button.animate(
          [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
          { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
        );
        animation.id = reorderAnimationId;
      });
  };

  function reorder(from: number, to: number) {
    if (from === to) return;
    flushSync(() => onReorder(from, to));
    announce(t("已移到第 {0} 位", "Moved to position {0}", to + 1));
  }

  function paint(autoScroll: boolean) {
    const active = drag.current;
    const scroller = list.current;
    if (!active?.started || !scroller) return false;
    const { rows, from, y, startY, scrollTop } = active;
    const bounds = scroller.getBoundingClientRect();
    const before = scroller.scrollTop;
    if (autoScroll && y >= bounds.top && y <= bounds.bottom) {
      if (y < bounds.top + 24) scroller.scrollTop -= Math.ceil((bounds.top + 24 - y) / 2);
      else if (y > bounds.bottom - 24)
        scroller.scrollTop += Math.ceil((y - bounds.bottom + 24) / 2);
    }
    const source = rows[from];
    const shift = y - startY + scroller.scrollTop - scrollTop;
    const center = source.top + source.height / 2 + shift;
    let to = from;
    if (shift > 0) {
      while (to + 1 < rows.length && center >= rows[to + 1].top + rows[to + 1].height / 2) to++;
    } else {
      while (to > 0 && center <= rows[to - 1].top + rows[to - 1].height / 2) to--;
    }
    // A translated row must stay inside the original list, or it extends the scroll range.
    const offset = Math.max(
      rows[0].top - source.top,
      Math.min(shift, rows[rows.length - 1].top - source.top),
    );
    source.button.style.transform = `translateY(${offset}px)`;
    if (to !== active.to) {
      // The original slots stay fixed while neighboring rows slide out of the way.
      rows.forEach((row, index) => {
        if (index === from) return;
        let slot = index;
        if (index > from && index <= to) slot--;
        if (index < from && index >= to) slot++;
        row.button.style.transform = `translateY(${rows[slot].top - row.top}px)`;
      });
    }
    active.to = to;
    return before !== scroller.scrollTop;
  }

  function tick() {
    frame.current = paint(true) ? requestAnimationFrame(tick) : 0;
  }

  function finish(commit: boolean) {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!active.started) return;
    const scroller = list.current!;
    delete scroller.dataset.modalEscape;
    const button = active.rows[active.from].button;
    settle(
      active.rows.map((row) => row.button),
      () => {
        if (commit) reorder(active.from, active.to);
      },
    );
    button.focus({ preventScroll: true });
  }

  function start(event: PointerEvent<HTMLButtonElement>, index: number) {
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    suppressClick.current = false;
    if (items.length < 2) return;
    const scroller = list.current!;
    drag.current = {
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      y: event.clientY,
      scrollTop: scroller.scrollTop,
      from: index,
      to: index,
      started: false,
      rows: rows().map((button) => ({
        button,
        top: button.offsetTop,
        height: button.offsetHeight,
      })),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return (
    <div
      ref={list}
      className="quick-start-list"
      role="group"
      aria-label={t("提示列表，可拖动排序", "Prompts, drag to reorder")}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active || event.pointerId !== active.pointer) return;
        if (!active.started) {
          if (Math.hypot(event.clientX - active.startX, event.clientY - active.startY) < 5) return;
          active.started = true;
          suppressClick.current = true;
          event.currentTarget.dataset.modalEscape = "";
          for (const { button } of active.rows) stopReorderAnimation(button);
          const button = active.rows[active.from].button;
          button.dataset.dragging = "";
          button.focus({ preventScroll: true });
        }
        active.y = event.clientY;
        if (!frame.current) frame.current = requestAnimationFrame(tick);
      }}
      onPointerUp={(event) => {
        const active = drag.current;
        if (!active || event.pointerId !== active.pointer) return;
        active.y = event.clientY;
        paint(false);
        const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
        finish(
          event.clientX >= left &&
            event.clientX <= right &&
            event.clientY >= top &&
            event.clientY <= bottom,
        );
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointer === event.pointerId) finish(false);
      }}
      onScroll={() => {
        if (drag.current?.started && !frame.current) frame.current = requestAnimationFrame(tick);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current?.started) {
          event.preventDefault();
          finish(false);
        }
      }}
    >
      {items.map((item, index) => (
        <UiButton
          type="button"
          key={item.id}
          className={`quick-start-row${item.id === selected ? " selected" : ""}`}
          draggable={false}
          aria-pressed={item.id === selected}
          aria-keyshortcuts={items.length > 1 ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
          onPointerDown={(event) => start(event, index)}
          onClick={(event) => {
            if (!suppressClick.current || event.detail === 0) onSelect(item.id);
          }}
          onKeyDown={(event) => {
            if (drag.current || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key))
              return;
            event.preventDefault();
            const to = index + (event.key === "ArrowUp" ? -1 : 1);
            if (to < 0 || to >= items.length) return;
            const button = event.currentTarget;
            settle(rows(), () => reorder(index, to));
            button.focus({ preventScroll: true });
            button.scrollIntoView({ block: "nearest" });
          }}
        >
          <GripVertical size={14} aria-hidden="true" />
          <span>{item.title || t("未命名提示", "Untitled prompt")}</span>
        </UiButton>
      ))}
      <UiButton
        type="button"
        className="quick-start-add"
        disabled={items.length >= quickStartLimit}
        onClick={onAdd}
      >
        <Plus size={14} />
        {t("添加提示", "Add prompt")}
      </UiButton>
      <span className="quick-start-sort-status" role="status">
        {announcement}
      </span>
    </div>
  );
}
