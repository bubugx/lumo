import { Button } from "@lumo/ui";
import { canAnimate } from "@lumo/ui/motion";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { call, desktop, errorText } from "../lib/bridge";
import { setComputerScope } from "../lib/computer-workspace";
import { t } from "../lib/i18n";
import { useMainNavigation } from "../lib/main-navigation";
import { useHub } from "../lib/store";
import { PluginIcon } from "./PluginIcon";

type DragGesture = {
  id: string;
  pointerId: number;
  x: number;
  y: number;
  slots?: NavigationSlot[];
  from: number;
  to: number;
};

type NavigationSlot = {
  element: HTMLElement;
  top: number;
  bottom: number;
  center: number;
};

const reorderAnimationId = "main-navigation-reorder";

function navigationEntries(rail: HTMLElement) {
  return [...rail.querySelectorAll<HTMLElement>("[data-navigation-entry]")];
}

function stopReorderAnimation(element: HTMLElement) {
  element
    .getAnimations()
    .find((animation) => animation.id === reorderAnimationId)
    ?.cancel();
}

function measureSlots(rail: HTMLElement): NavigationSlot[] {
  const elements = navigationEntries(rail);
  elements.forEach(stopReorderAnimation);
  return elements.map((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return { element, top, bottom, center: (top + bottom) / 2 };
  });
}

function paintDrag(current: DragGesture, event: PointerEvent<HTMLElement>) {
  const slots = current.slots!;
  const source = slots[current.from];
  const first = slots[0];
  const last = slots[slots.length - 1];
  const shift = Math.max(
    first.top - source.top,
    Math.min(event.clientY - current.y, last.top - source.top),
  );
  const rail = event.currentTarget.getBoundingClientRect();
  const inside =
    event.clientX >= rail.left &&
    event.clientX < rail.right &&
    event.clientY >= first.top - 4 &&
    event.clientY <= last.bottom + 4;

  source.element.style.transform = `translateY(${shift}px)`;
  // Hit-test the fixed slots, so the moving icons cannot change their own drop targets.
  const center = source.center + shift;
  const target = inside
    ? slots.reduce(
        (nearest, slot, index) =>
          Math.abs(slot.center - center) < Math.abs(slots[nearest].center - center)
            ? index
            : nearest,
        current.from,
      )
    : -1;
  if (target === current.to) return;
  slots.forEach((slot, index) => {
    if (index === current.from) return;
    let next = index;
    if (index > current.from && index <= target) next--;
    if (target >= 0 && index < current.from && index >= target) next++;
    slot.element.style.transform = `translateY(${slots[next].top - slot.top}px)`;
  });
  current.to = target;
}

export function MainNavigation({
  inboxCount,
  children,
}: {
  inboxCount: number;
  children: ReactNode;
}) {
  const { page, pluginId, pluginSurface, update, notify } = useHub(
    useShallow(({ page, pluginId, pluginSurface, update, notify }) => ({
      page,
      pluginId,
      pluginSurface,
      update,
      notify,
    })),
  );
  const { entries, move } = useMainNavigation();
  const gesture = useRef<DragGesture>(null);
  const suppressClick = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  const [badges, setBadges] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let updated = false;
    let stop: (() => void) | undefined;
    void listen<Record<string, number>>("plugin-sidebar-badges", ({ payload }) => {
      updated = true;
      if (active) setBadges(payload);
    })
      .then(async (unlisten) => {
        if (!active) return unlisten();
        stop = unlisten;
        const initial = await call<Record<string, number>>("plugin_sidebar_badges");
        if (active && !updated) setBadges(initial);
      })
      .catch(() => {});
    return () => {
      active = false;
      stop?.();
    };
  }, []);

  function reorder(source: string, target?: string) {
    const entry = entries.find((entry) => entry.id === source);
    const index = entries.findIndex((entry) => entry.id === target);
    if (!entry || index < 0 || source === target) return;
    try {
      move(source, entries[index].id);
      setAnnouncement(
        t("{0} 已移至第 {1} 位", "{0} moved to position {1}", entry.label, index + 1),
      );
    } catch (error) {
      notify(errorText(error));
    }
  }

  function settle(rail: HTMLElement, commit: () => void) {
    const elements = navigationEntries(rail);
    const animate = canAnimate();
    const before = animate ? elements.map((element) => element.getBoundingClientRect().top) : [];
    delete rail.dataset.reordering;
    for (const element of elements) {
      stopReorderAnimation(element);
      delete element.dataset.dragging;
      element.style.removeProperty("transform");
    }
    // Commit the order and cleared transforms together, then glide into the final slots.
    flushSync(commit);
    if (!animate) return;
    const after = elements.map((element) => element.getBoundingClientRect().top);
    elements.forEach((element, index) => {
      const delta = before[index] - after[index];
      if (Math.abs(delta) < 1) return;
      const animation = element.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
        { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
      animation.id = reorderAnimationId;
    });
  }

  function finishDrag(rail: HTMLElement, commit: boolean) {
    const current = gesture.current;
    gesture.current = null;
    if (!current?.slots) return;
    const target = current.slots[current.to]?.element.dataset.navigationEntry;
    settle(rail, () => {
      if (commit) reorder(current.id, target);
    });
    if (rail.hasPointerCapture(current.pointerId)) rail.releasePointerCapture(current.pointerId);
    current.slots[current.from].element.focus({ preventScroll: true });
  }

  function endDrag(event: PointerEvent<HTMLElement>, commit: boolean) {
    const current = gesture.current;
    if (event.pointerId !== current?.pointerId) return;
    if (commit && current.slots) paintDrag(current, event);
    finishDrag(event.currentTarget, commit);
  }

  return (
    <nav
      className="navigation-rail"
      aria-label={t("主导航", "Main navigation")}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || gesture.current) return;
        suppressClick.current = false;
        const entry = (event.target as Element).closest<HTMLElement>("[data-navigation-entry]");
        if (!entry?.dataset.navigationEntry) return;
        gesture.current = {
          id: entry.dataset.navigationEntry,
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          from: -1,
          to: -1,
        };
      }}
      onPointerMove={(event) => {
        const current = gesture.current;
        if (event.pointerId !== current?.pointerId) return;
        if (event.pointerType === "mouse" && !event.buttons) {
          endDrag(event, false);
          return;
        }
        if (!current.slots) {
          if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
          const slots = measureSlots(event.currentTarget);
          const from = slots.findIndex(
            ({ element }) => element.dataset.navigationEntry === current.id,
          );
          if (from < 0 || slots.length < 2) {
            gesture.current = null;
            return;
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          current.slots = slots;
          current.from = from;
          current.to = from;
          suppressClick.current = true;
          event.currentTarget.dataset.reordering = "";
          slots[from].element.dataset.dragging = "";
          slots[from].element.focus({ preventScroll: true });
        }
        paintDrag(current, event);
      }}
      onPointerUp={(event) => endDrag(event, true)}
      onPointerCancel={(event) => endDrag(event, false)}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) endDrag(event, false);
      }}
      onPointerLeave={(event) => {
        if (!gesture.current?.slots) endDrag(event, false);
      }}
      onClickCapture={(event) => {
        if (!suppressClick.current || event.detail === 0) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !gesture.current?.slots) return;
        event.preventDefault();
        event.stopPropagation();
        finishDrag(event.currentTarget, false);
      }}
    >
      {entries.map((entry, index) => {
        const active =
          page === entry.page &&
          (entry.page !== "plugin" ||
            (pluginSurface === "sidebar" && pluginId === entry.plugin.id));
        const pluginCount = entry.page === "plugin" ? (badges[entry.plugin.id] ?? 0) : 0;
        const count = entry.page === "inbox" ? inboxCount : pluginCount;
        const label = count
          ? t("{0} · {1} 项待处理", "{0} · {1} pending", entry.label, count)
          : entry.label;
        return (
          <Button
            key={entry.id}
            className={active ? "active" : ""}
            data-navigation-entry={entry.id}
            title={t("{0} · 拖动排序", "{0} · Drag to reorder", label)}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onDragStart={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (
                gesture.current ||
                !event.altKey ||
                (event.key !== "ArrowUp" && event.key !== "ArrowDown")
              )
                return;
              event.preventDefault();
              const target = entries[index + (event.key === "ArrowUp" ? -1 : 1)]?.id;
              if (target) {
                const button = event.currentTarget;
                const rail = button.closest<HTMLElement>(".navigation-rail")!;
                settle(rail, () => reorder(entry.id, target));
                button.focus({ preventScroll: true });
              }
            }}
            onClick={() => {
              if (entry.page === "teams" && page !== "teams") setComputerScope("teams", "local");
              update(
                entry.page === "plugin"
                  ? {
                      page: "plugin",
                      pluginId: entry.plugin.id,
                      pluginSurface: "sidebar",
                      tool: null,
                    }
                  : { page: entry.page },
              );
            }}
          >
            {entry.page === "plugin" ? (
              <PluginIcon plugin={entry.plugin} size={20} />
            ) : (
              <entry.icon size={20} />
            )}
            {count > 0 && (
              <span
                className={
                  pluginCount === 1 ? "navigation-badge navigation-badge-dot" : "navigation-badge"
                }
                aria-hidden="true"
              >
                {pluginCount === 1 ? null : count > 99 ? "99+" : count}
              </span>
            )}
          </Button>
        );
      })}
      <span className="navigation-inbox-status" role="status" aria-atomic="true">
        {inboxCount > 0
          ? t("任务 · {0} 项待处理", "Tasks · {0} pending", inboxCount)
          : t("暂无待处理任务", "No pending tasks")}
      </span>
      <span className="navigation-inbox-status" role="status" aria-atomic="true">
        {announcement}
      </span>
      {children}
    </nav>
  );
}
