import { getLocale, t as translate, useLocale } from "../lib/i18n";
import { useMemo, useRef, useState, type PointerEvent } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  FileCheck2,
  ListTodo,
  MessageSquare,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@lumo/ui";
import {
  lumoWorkNeedsAttention,
  lumoWorkState,
  lumoWorkStatus,
  type LumoWork,
} from "@lumo/protocol/lumo";
import { LumoAppearanceImage } from "./LumoAppearanceImage";
import { useHub } from "../lib/store";
import { deletedLumoTaskNotice, useLumoWork, openLumoWork } from "../lib/lumo-work";
import { useLumoReceipts } from "../lib/lumo-work-host";
import { formatTime } from "../lib/bridge";
import "./LumoActivity.less";

type ActivityItem = {
  id: string;
  at: number;
  title: string;
  detail: string;
  status?: string;
  kind: "task" | "session" | "schedule";
  work?: LumoWork;
};

type ConciergePosition = { x: number; y: number };
type ConciergeDrag = {
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  position?: ConciergePosition;
};
const conciergePositionKey = "lumo.concierge.position.v1";

function readConciergePosition(): ConciergePosition | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(conciergePositionKey) || "null");
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y))
      return { x: Math.min(100, Math.max(0, value.x)), y: Math.min(100, Math.max(0, value.y)) };
  } catch {}
  return undefined;
}

function activityDate(at: number) {
  if (!at) return translate("较早", "Earlier");
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return translate("今天", "Today");
  if (date.toDateString() === yesterday.toDateString()) return translate("昨天", "Yesterday");
  return date.toLocaleDateString(getLocale(), { month: "long", day: "numeric", weekday: "short" });
}

function activityIcon(item: ActivityItem) {
  if (item.kind === "schedule") return <CalendarClock size={17} aria-hidden="true" />;
  if (item.kind === "task") return <ListTodo size={17} aria-hidden="true" />;
  return <MessageSquare size={17} aria-hidden="true" />;
}

function activityTone(item: ActivityItem) {
  if (!item.work || item.work.status === "deleted") return "neutral";
  const state = lumoWorkState(item.work);
  if (state === "completed" || state === "succeeded") return "success";
  if (lumoWorkNeedsAttention(state)) return "attention";
  if (["error", "failed", "interrupted", "cancelled"].includes(state)) return "error";
  return "running";
}

function sessionActivityTime(session: { created: number; messages: { time: number }[] }) {
  return session.messages.at(-1)?.time || session.created;
}

function buildActivities(
  parentId: string,
  work: LumoWork[],
  sessions: ReturnType<typeof useHub.getState>["sessions"],
  schedules: ReturnType<typeof useHub.getState>["schedules"],
  legacyScheduleCreations: Record<string, number> | undefined,
) {
  const children = sessions.filter(
    (session) => session.lumoDelegation?.parentSessionId === parentId,
  );
  const childTimes = new Map(children.map((session) => [session.id, sessionActivityTime(session)]));
  const items: ActivityItem[] = work.map((item) => ({
    id: `work:${item.id}`,
    at: item.updatedAt || (item.sessionId ? childTimes.get(item.sessionId) : undefined) || 0,
    title: item.title,
    detail:
      item.status === "deleted"
        ? item.notice || deletedLumoTaskNotice
        : item.kind === "task"
          ? translate("已分配任务", "Task assigned")
          : translate("已创建执行会话", "Created executable session"),
    status: lumoWorkStatus(lumoWorkState(item), translate),
    kind: item.kind,
    work: item,
  }));
  for (const schedule of schedules || []) {
    const belongsToConcierge = schedule.createdBySessionId
      ? schedule.createdBySessionId === parentId
      : schedule.createdAt !== undefined &&
        legacyScheduleCreations?.[schedule.id] === schedule.createdAt;
    if (!belongsToConcierge) continue;
    items.push({
      id: `schedule:${schedule.id}`,
      at: schedule.createdAt || schedule.updatedAt || 0,
      title: schedule.name,
      detail: translate("已创建定时任务", "Scheduled task created"),
      status: schedule.enabled ? translate("已启用", "Enabled") : translate("已暂停", "Paused"),
      kind: "schedule",
    });
  }
  return items
    .filter((item) => item.at > 0 || item.work?.status === "deleted")
    .sort((left, right) => right.at - left.at)
    .slice(0, 120);
}

function ActivityRow({
  item,
  onOpen,
}: {
  item: ActivityItem;
  onOpen: (item: ActivityItem) => void;
}) {
  const tone = activityTone(item);
  const deleted = item.work?.status === "deleted";
  const Row = deleted ? "div" : Button;
  return (
    <Row className="lumo-activity-row" onClick={deleted ? undefined : () => onOpen(item)}>
      <span className={`lumo-activity-icon is-${item.kind}`}>{activityIcon(item)}</span>
      <span className="lumo-activity-copy">
        <strong title={item.title}>{item.title}</strong>
        <small title={deleted ? item.detail : undefined}>
          {item.detail}
          {item.at > 0 && ` · ${formatTime(item.at)}`}
        </small>
      </span>
      <span className={`lumo-activity-status is-${tone}`}>
        {tone === "success" ? (
          <CheckCircle2 size={13} />
        ) : tone === "attention" ? (
          <CircleAlert size={13} />
        ) : tone === "running" ? (
          <Clock3 size={13} />
        ) : (
          <FileCheck2 size={13} />
        )}
        {item.status}
      </span>
      {!deleted && <ChevronRight size={14} className="lumo-activity-chevron" aria-hidden="true" />}
    </Row>
  );
}

function LumoConciergeButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const appearance = useHub((state) => state.lumoAppearance);
  const [position, setPosition] = useState(readConciergePosition);
  const drag = useRef<ConciergeDrag>(undefined);
  const suppressClick = useRef(false);
  const updatePosition = (event: PointerEvent<HTMLButtonElement>) => {
    const gesture = drag.current;
    if (gesture?.pointerId !== event.pointerId) return;
    const { clientX, clientY, currentTarget: button } = event;
    if (!gesture.position && Math.hypot(clientX - gesture.startX, clientY - gesture.startY) < 4)
      return;
    const conversation = button.closest<HTMLElement>(".conversation");
    if (!conversation?.clientWidth || !conversation.clientHeight) return;
    const bounds = conversation.getBoundingClientRect();
    const { clientWidth: width, clientHeight: height } = conversation;
    const left = Math.max(
      0,
      Math.min(
        width - button.offsetWidth,
        clientX - bounds.left - conversation.clientLeft - gesture.offsetX,
      ),
    );
    const top = Math.max(
      0,
      Math.min(
        height - button.offsetHeight,
        clientY - bounds.top - conversation.clientTop - gesture.offsetY,
      ),
    );
    // Keep the stored horizontal center and vertical top compatible with saved positions.
    gesture.position = {
      x: ((left + button.offsetWidth / 2) / width) * 100,
      y: (top / height) * 100,
    };
    suppressClick.current = true;
    setPosition(gesture.position);
  };
  const endDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const gesture = drag.current;
    if (gesture?.pointerId !== event.pointerId) return;
    drag.current = undefined;
    if (gesture.position) {
      try {
        localStorage.setItem(conciergePositionKey, JSON.stringify(gesture.position));
      } catch {
        // The gesture still works when storage is unavailable.
      }
    }
  };
  return (
    <Button
      className={`lumo-concierge-trigger${open ? " is-open" : ""}`}
      aria-label={
        open
          ? translate("关闭管家活动", "Closure of housekeeper activities")
          : translate("打开管家活动", "Open housekeeper activities")
      }
      title={
        open
          ? translate("关闭管家活动", "Closure of housekeeper activities")
          : translate("查看管家活动", "View housekeeper activities")
      }
      style={
        position && {
          left: `clamp(0px, calc(${position.x}% - var(--concierge-size) / 2), calc(100% - var(--concierge-size)))`,
          top: `clamp(0px, ${position.y}%, calc(100% - var(--concierge-size)))`,
        }
      }
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        const { currentTarget: button, clientX, clientY, pointerId } = event;
        const bounds = button.getBoundingClientRect();
        drag.current = {
          pointerId,
          startX: clientX,
          startY: clientY,
          offsetX: clientX - bounds.left,
          offsetY: clientY - bounds.top,
        };
        suppressClick.current = false;
        button.setPointerCapture(pointerId);
      }}
      onPointerMove={updatePosition}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onClick={(event) => {
        if (!suppressClick.current || event.detail === 0) onToggle();
        suppressClick.current = false;
      }}
    >
      <LumoAppearanceImage appearance={appearance} />
    </Button>
  );
}

export function LumoActivity({ sessionId }: { sessionId: string }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const work = useLumoWork(sessionId);
  const sessions = useHub((state) => state.sessions);
  const schedules = useHub((state) => state.schedules);
  const legacyScheduleCreations = useLumoReceipts(
    (state) => state.legacyScheduleCreations[sessionId],
  );
  const activities = useMemo(
    () => buildActivities(sessionId, work, sessions, schedules, legacyScheduleCreations),
    [sessionId, work, sessions, schedules, legacyScheduleCreations, locale],
  );
  const groups = useMemo(() => {
    const grouped = new Map<string, ActivityItem[]>();
    for (const item of activities)
      grouped.set(activityDate(item.at), [...(grouped.get(activityDate(item.at)) || []), item]);
    return [...grouped.entries()];
  }, [activities]);
  const openItem = (item: ActivityItem) => {
    if (item.work) openLumoWork(sessionId, item.work);
    else useHub.getState().update({ page: "schedules" });
    setOpen(false);
  };
  return (
    <>
      <LumoConciergeButton open={open} onToggle={() => setOpen((current) => !current)} />
      <div className="lumo-activity-scrim" hidden={!open} onClick={() => setOpen(false)} />
      <aside
        className={`lumo-activity-drawer${open ? " is-open" : ""}`}
        aria-label={translate("管家活动", "Housekeeper activities")}
        aria-hidden={!open}
        inert={!open || undefined}
      >
        <header className="lumo-activity-header">
          <div>
            <h2>{translate("活动", "Activities")}</h2>
          </div>
          <Button
            className="icon-button"
            aria-label={translate("关闭管家活动", "Closure of housekeeper activities")}
            onClick={() => setOpen(false)}
          >
            <X size={17} />
          </Button>
        </header>
        <div className="lumo-activity-list">
          {groups.length ? (
            groups.map(([date, items]) => (
              <section className="lumo-activity-day" key={date}>
                <h3>{date}</h3>
                {items.map((item) => (
                  <ActivityRow key={item.id} item={item} onOpen={openItem} />
                ))}
              </section>
            ))
          ) : (
            <div className="lumo-activity-empty">
              <Sparkles size={24} />
              <strong>{translate("还没有管家活动", "There's no housekeeper.")}</strong>
              <span>
                {translate(
                  "告诉管家你的目标，任务和执行会话会显示在这里。",
                  "Tell the butler your goal, mission and executive session will be displayed here.",
                )}
              </span>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
