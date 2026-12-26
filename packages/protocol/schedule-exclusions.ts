import { chineseCopy, type Translate } from "./localization.ts";

export type ScheduleExclusion =
  | { kind: "daily"; start: string; end: string }
  | { kind: "weekly"; weekdays: number[]; start: string; end: string }
  | { kind: "range"; start: string; end: string }
  | { kind: "once"; at: string };

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minuteOfDay = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const localTimestamp = (value: string) => new Date(value.replace(" ", "T")).getTime();
function validLocalTime(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(value)) return false;
  const date = new Date(value.replace(" ", "T"));
  const parts = value.split(/[-T :]/).map(Number);
  return (
    Number.isFinite(date.getTime()) &&
    [
      date.getFullYear(),
      date.getMonth() + 1,
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
    ].every((part, index) => part === parts[index])
  );
}

export function scheduleExclusionsError(value: unknown): string {
  if (value === undefined) return "";
  if (!Array.isArray(value) || value.length > 20) return "禁用时间最多支持 20 条规则。";
  for (const [index, rule] of value.entries()) {
    const prefix = `第 ${index + 1} 条禁用规则`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule))
      return `${prefix}无效，请重新添加。`;
    const keys =
      rule.kind === "once"
        ? ["kind", "at"]
        : rule.kind === "weekly"
          ? ["kind", "weekdays", "start", "end"]
          : ["kind", "start", "end"];
    if (Object.keys(rule).some((key) => !keys.includes(key))) return `${prefix}包含未支持的字段。`;
    if (rule.kind === "once") {
      if (!validLocalTime(rule.at)) return `${prefix}请选择有效的日期和时间。`;
    } else if (rule.kind === "range") {
      if (!validLocalTime(rule.start) || !validLocalTime(rule.end))
        return `${prefix}请选择有效的开始和结束时间。`;
      if (localTimestamp(rule.end) <= localTimestamp(rule.start))
        return `${prefix}的结束时间必须晚于开始时间。`;
    } else if (rule.kind === "daily" || rule.kind === "weekly") {
      if (
        typeof rule.start !== "string" ||
        typeof rule.end !== "string" ||
        !clock.test(rule.start) ||
        !clock.test(rule.end)
      )
        return `${prefix}的时间须为 00:00–23:59。`;
      if (
        rule.kind === "weekly" &&
        (!Array.isArray(rule.weekdays) ||
          !rule.weekdays.length ||
          rule.weekdays.length > 7 ||
          rule.weekdays.some(
            (day: unknown) => !Number.isInteger(day) || Number(day) < 0 || Number(day) > 6,
          ))
      )
        return `${prefix}请至少选择一个星期。`;
    } else return `${prefix}类型无效，请重新添加。`;
  }
  return "";
}

/** Returns the end of a matching window. Start is inclusive, end is exclusive. */
export function scheduleExclusionEnd(
  rules: ScheduleExclusion[] | undefined,
  at: number,
): number | undefined {
  let end: number | undefined;
  for (const rule of rules || []) {
    let boundary: number | undefined;
    if (rule.kind === "once" || rule.kind === "range") {
      const start = localTimestamp(rule.kind === "once" ? rule.at : rule.start);
      const finish = rule.kind === "once" ? start + 60000 : localTimestamp(rule.end);
      if (at >= start && at < finish) boundary = finish;
    } else {
      const date = new Date(at);
      const minute = date.getHours() * 60 + date.getMinutes();
      const start = minuteOfDay(rule.start),
        finish = minuteOfDay(rule.end);
      const includes = (day: number) => rule.kind === "daily" || rule.weekdays.includes(day);
      let dayOffset: number | undefined;
      if (start === finish) {
        if (includes(date.getDay())) dayOffset = 1;
      } else if (start < finish) {
        if (includes(date.getDay()) && minute >= start && minute < finish) dayOffset = 0;
      } else if (minute >= start && includes(date.getDay())) dayOffset = 1;
      else if (minute < finish && includes((date.getDay() + 6) % 7)) dayOffset = 0;
      if (dayOffset !== undefined) {
        date.setDate(date.getDate() + dayOffset);
        date.setHours(
          start === finish ? 0 : Math.floor(finish / 60),
          start === finish ? 0 : finish % 60,
          0,
          0,
        );
        boundary = date.getTime();
        // setHours selects the first repeated clock time when DST ends.
        if (boundary <= at)
          boundary += (new Date(at).getTimezoneOffset() - date.getTimezoneOffset()) * 60000;
      }
    }
    if (boundary !== undefined) end = Math.max(end ?? boundary, boundary);
  }
  return end;
}

export function scheduleExclusionText(
  rule: ScheduleExclusion,
  translate: Translate = chineseCopy,
): string {
  if (rule.kind === "once")
    return `${rule.at.replace("T", " ")} · ${translate("跳过这一分钟", "Skip this minute")}`;
  if (rule.kind === "range")
    return `${rule.start.replace("T", " ")} ${translate("至", "to")} ${rule.end.replace("T", " ")}`;
  const weekdays =
    rule.kind === "weekly"
      ? [1, 2, 3, 4, 5, 6, 0].filter((day) => rule.weekdays.includes(day))
      : [];
  const englishDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const days =
    rule.kind === "daily"
      ? translate("每天", "Daily")
      : translate(
          `每周 ${weekdays.map((day) => "日一二三四五六"[day]).join("、")}`,
          `Weekly on ${weekdays.map((day) => englishDays[day]).join(", ")}`,
        );
  const time =
    rule.start === rule.end
      ? translate("全天", "All day")
      : rule.start > rule.end
        ? translate(`${rule.start}–次日 ${rule.end}`, `${rule.start}–${rule.end} (next day)`)
        : `${rule.start}–${rule.end}`;
  return `${days} · ${time}`;
}
