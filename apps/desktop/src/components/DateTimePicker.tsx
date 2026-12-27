import { t as translate, useLocale } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3 } from "lucide-react";
import { Popover } from "./Popover";
import { Select } from "./Select";
import "../date-time-picker.less";
const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const localValue = (d: Date) => `${dayKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
function pickerDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : new Date();
}
const weekday = () => [
  translate("日", "Sun"),
  translate("一", "Mon"),
  translate("二", "Tue"),
  translate("三", "Wed"),
  translate("四", "Thu"),
  translate("五", "Fri"),
  translate("六", "Sat"),
];
/** A shared calendar/time popover. The value is local time, never a UTC ISO string. */
export function DateTimePicker({
  value,
  onChange,
  label,
  disabled,
  min,
  max,
  triggerIcon,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  min?: Date;
  max?: Date;
  triggerIcon?: ReactNode;
}) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => pickerDate(value));
  const [month, setMonth] = useState(() => monthStart(draft));
  const [focus, setFocus] = useState(() => dayKey(draft));
  const cells = useRef(new Map<string, HTMLButtonElement>());
  const format = useMemo(
    () => ({
      month: new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }),
      day: new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }),
      dateTime: new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
    }),
    [locale],
  );
  const monthLabel = format.month.format(month);
  const currentValue = new Date(value);
  function changeOpen(next: boolean) {
    if (next) {
      const date = pickerDate(value);
      setDraft(date);
      setMonth(monthStart(date));
      setFocus(dayKey(date));
    }
    setOpen(next);
  }
  useLayoutEffect(() => {
    if (open) cells.current.get(focus)?.focus();
  }, [open, focus, month]);
  const minimum = min ? dayStart(min).getTime() : -Infinity;
  const maximum = max ? dayStart(max).getTime() : Infinity;
  const blocked = (day: Date) =>
    dayStart(day).getTime() < minimum || dayStart(day).getTime() > maximum;
  function pickDay(day: Date) {
    if (blocked(day)) return;
    const next = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      draft.getHours(),
      draft.getMinutes(),
    );
    if (max && next > max) next.setHours(max.getHours(), max.getMinutes());
    if (min && next < min) next.setHours(min.getHours(), min.getMinutes());
    setDraft(next);
    setMonth(monthStart(day));
    setFocus(dayKey(day));
  }
  function moveMonth(by: number) {
    let next = new Date(month.getFullYear(), month.getMonth() + by, 1);
    if (min && next < dayStart(min)) next = dayStart(min);
    if (max && next > dayStart(max)) next = dayStart(max);
    setMonth(monthStart(next));
    setFocus(dayKey(next));
  }
  function keyDay(event: KeyboardEvent<HTMLButtonElement>, day: Date) {
    let next = new Date(day);
    const movement: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -day.getDay(),
      End: 6 - day.getDay(),
    };
    if (event.key in movement) next.setDate(day.getDate() + movement[event.key]);
    else if (event.key === "PageUp" || event.key === "PageDown") {
      const offset = (event.key === "PageUp" ? -1 : 1) * (event.shiftKey ? 12 : 1);
      next = new Date(day.getFullYear(), day.getMonth() + offset, 1);
      next.setDate(
        Math.min(day.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()),
      );
    } else return;
    event.preventDefault();
    if (min && next < dayStart(min)) next = dayStart(min);
    if (max && next > dayStart(max)) next = dayStart(max);
    setMonth(monthStart(next));
    setFocus(dayKey(next));
  }
  const first = new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay());
  const days = Array.from(
    { length: 42 },
    (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i),
  );
  const selected = dayKey(draft),
    today = dayKey(new Date());
  const valid =
    Number.isFinite(draft.getTime()) && (!min || draft >= min) && (!max || draft <= max);
  const previousEnd = new Date(month.getFullYear(), month.getMonth(), 0);
  const nextStart = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  function timePart(part: "hour" | "minute", value: string) {
    const next = new Date(draft);
    if (part === "hour") next.setHours(Number(value));
    else next.setMinutes(Number(value));
    if (max && next > max) next.setTime(max.getTime());
    if (min && next < min) next.setTime(min.getTime());
    setDraft(next);
  }
  const timeOptions = (part: "hour" | "minute", count: number) =>
    Array.from({ length: count }, (_, i) => {
      const next = new Date(draft);
      if (part === "hour") next.setHours(i, 0);
      else next.setMinutes(i);
      const last = new Date(next);
      if (part === "hour") last.setMinutes(59);
      return {
        value: String(i),
        label: pad(i),
        disabled: (!!max && next > max) || (!!min && last < min),
      };
    });
  return (
    <Popover
      label={translate("选择{0}", "Select {0}", label)}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        cells.current.get(focus)?.focus();
      }}
      open={open}
      onOpenChange={changeOpen}
      side="bottom"
      className="date-time-popover"
      tooltip={triggerIcon ? label : undefined}
      trigger={
        <UiButton
          type="button"
          className={triggerIcon ? "icon-button" : "date-time-trigger lumo-field-trigger"}
          aria-label={label}
          disabled={disabled}
        >
          {triggerIcon ?? (
            <>
              <CalendarDays size={15} />
              <span>
                {Number.isFinite(currentValue.getTime())
                  ? format.dateTime.format(currentValue)
                  : translate("选择日期和时间", "Select date and time")}
              </span>
              <ChevronDown size={13} />
            </>
          )}
        </UiButton>
      }
    >
      <div className="date-time-month">
        <span aria-live="polite">{monthLabel}</span>
        <div>
          <UiButton
            type="button"
            aria-label={translate("上个月", "Previous month")}
            disabled={previousEnd.getTime() < minimum}
            onClick={() => moveMonth(-1)}
          >
            <ChevronLeft size={16} />
          </UiButton>
          <UiButton
            type="button"
            aria-label={translate("下个月", "Next Month")}
            disabled={nextStart.getTime() > maximum}
            onClick={() => moveMonth(1)}
          >
            <ChevronRight size={16} />
          </UiButton>
        </div>
      </div>
      <div className="date-time-calendar" role="grid" aria-label={monthLabel}>
        <div className="date-time-weekdays" role="row">
          {weekday().map((day) => (
            <span role="columnheader" key={day}>
              {day}
            </span>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, week) => (
          <div className="date-time-week" role="row" key={week}>
            {days.slice(week * 7, week * 7 + 7).map((day) => {
              const key = dayKey(day);
              return (
                <UiButton
                  key={key}
                  ref={(el) => {
                    if (el) cells.current.set(key, el);
                    else cells.current.delete(key);
                  }}
                  type="button"
                  role="gridcell"
                  aria-label={format.day.format(day)}
                  aria-selected={key === selected}
                  aria-current={key === today ? "date" : undefined}
                  className={`${day.getMonth() !== month.getMonth() ? "outside" : ""} ${key === today ? "today" : ""}`}
                  disabled={blocked(day)}
                  tabIndex={key === focus ? 0 : -1}
                  onKeyDown={(event) => keyDay(event, day)}
                  onClick={() => pickDay(day)}
                >
                  {day.getDate()}
                </UiButton>
              );
            })}
          </div>
        ))}
      </div>
      <div className="date-time-clock">
        <Clock3 size={15} />
        <span>{translate("时间", "Time")}</span>
        <Select
          label={translate("{0}小时", "{0} hour", label)}
          value={String(draft.getHours())}
          onValueChange={(v) => timePart("hour", v)}
          options={timeOptions("hour", 24)}
        />
        <span>:</span>
        <Select
          label={translate("{0}分钟", "{0} minute", label)}
          value={String(draft.getMinutes())}
          onValueChange={(v) => timePart("minute", v)}
          options={timeOptions("minute", 60)}
        />
      </div>
      <div className="date-time-footer">
        <UiButton
          type="button"
          onClick={() => {
            const now = new Date();
            now.setSeconds(0, 0);
            const next = max && now > max ? new Date(max) : min && now < min ? new Date(min) : now;
            setDraft(next);
            setMonth(monthStart(next));
            setFocus(dayKey(next));
          }}
        >
          {translate("此刻", "Now")}
        </UiButton>
        <UiButton
          type="button"
          className="date-time-confirm"
          disabled={!valid}
          onClick={() => {
            onChange(localValue(draft));
            setOpen(false);
          }}
        >
          {translate("确定", "OK")}
        </UiButton>
      </div>
    </Popover>
  );
}
