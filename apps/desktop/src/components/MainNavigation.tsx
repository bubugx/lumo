import { Button } from "@lumo/ui";
import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useMainNavigation } from "../lib/main-navigation";
import { useHub } from "../lib/store";
import { PluginIcon } from "./PluginIcon";

type DragGesture = {
  id: string;
  pointerId: number;
  x: number;
  y: number;
  started: boolean;
};

function entryAt({ currentTarget, clientX, clientY }: PointerEvent<HTMLElement>) {
  const rail = currentTarget.getBoundingClientRect();
  if (clientX < rail.left || clientX >= rail.right) return undefined;
  return [...currentTarget.querySelectorAll<HTMLElement>("[data-navigation-entry]")].find(
    (entry) => {
      const { top, bottom } = entry.getBoundingClientRect();
      return clientY >= top - 4 && clientY <= bottom + 4;
    },
  )?.dataset.navigationEntry;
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
  const [drag, setDrag] = useState<{ source: string; target?: string }>();
  const [announcement, setAnnouncement] = useState("");
  const sourceIndex = drag ? entries.findIndex(({ id }) => id === drag.source) : -1;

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

  function endDrag(event: PointerEvent<HTMLElement>, commit: boolean) {
    const current = gesture.current;
    if (event.pointerId !== current?.pointerId) return;
    gesture.current = null;
    if (!current.started) return;
    setDrag(undefined);
    if (commit) reorder(current.id, entryAt(event));
  }

  return (
    <nav
      className={`navigation-rail${drag ? " is-reordering" : ""}`}
      aria-label={t("主导航", "Main navigation")}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        const entry = (event.target as Element).closest<HTMLElement>("[data-navigation-entry]");
        if (!entry?.dataset.navigationEntry) return;
        gesture.current = {
          id: entry.dataset.navigationEntry,
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          started: false,
        };
      }}
      onPointerMove={(event) => {
        const current = gesture.current;
        if (event.pointerId !== current?.pointerId) return;
        if (event.pointerType === "mouse" && !event.buttons) {
          endDrag(event, false);
          return;
        }
        if (!current.started) {
          if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          current.started = true;
          suppressClick.current = true;
        }
        const target = entryAt(event);
        setDrag((previous) =>
          previous?.source === current.id && previous.target === target
            ? previous
            : { source: current.id, target },
        );
      }}
      onPointerUp={(event) => endDrag(event, true)}
      onPointerCancel={(event) => endDrag(event, false)}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) endDrag(event, false);
      }}
      onPointerLeave={(event) => {
        if (!gesture.current?.started) endDrag(event, false);
      }}
      onClickCapture={(event) => {
        if (!suppressClick.current || event.detail === 0) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !gesture.current?.started) return;
        event.stopPropagation();
        gesture.current = null;
        setDrag(undefined);
      }}
    >
      {entries.map((entry, index) => {
        const active =
          page === entry.page &&
          (entry.page !== "plugin" ||
            (pluginSurface === "sidebar" && pluginId === entry.plugin.id));
        const label =
          entry.page === "inbox" && inboxCount
            ? t("{0} · {1} 项待处理", "{0} · {1} pending", entry.label, inboxCount)
            : entry.label;
        let className = active ? "active" : "";
        if (drag?.source === entry.id) className += " navigation-drag-source";
        else if (sourceIndex >= 0 && drag?.target === entry.id)
          className += sourceIndex < index ? " navigation-drop-after" : " navigation-drop-before";
        return (
          <Button
            key={entry.id}
            className={className}
            data-navigation-entry={entry.id}
            title={t("{0} · 拖动排序", "{0} · Drag to reorder", label)}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onDragStart={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
              event.preventDefault();
              reorder(entry.id, entries[index + (event.key === "ArrowUp" ? -1 : 1)]?.id);
            }}
            onClick={() =>
              update(
                entry.page === "plugin"
                  ? {
                      page: "plugin",
                      pluginId: entry.plugin.id,
                      pluginSurface: "sidebar",
                      tool: null,
                    }
                  : { page: entry.page },
              )
            }
          >
            {entry.page === "plugin" ? (
              <PluginIcon plugin={entry.plugin} size={20} />
            ) : (
              <entry.icon size={20} />
            )}
            {entry.page === "inbox" && inboxCount > 0 && (
              <span className="navigation-badge" aria-hidden="true">
                {inboxCount > 99 ? "99+" : inboxCount}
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
