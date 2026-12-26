import { t as translate } from "../lib/i18n";
import { Button, Input } from "@lumo/ui";
import { ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  scheduleExclusionText,
  scheduleExclusionsError,
  type ScheduleExclusion,
} from "@lumo/protocol/schedule-exclusions";
import { Select } from "./Select";
import { TimePicker } from "./TimePicker";
import { DateTimePicker } from "./DateTimePicker";
import { Modal } from "./Modal";

const ruleTabs = [
  {
    value: "daily",
    get label() {
      return translate("每天时段", "Daily period");
    },
  },
  {
    value: "weekly",
    get label() {
      return translate("每周时段", "Weekly period");
    },
  },
  {
    value: "date",
    get label() {
      return translate("指定日期", "Specified date");
    },
  },
] as const;
type RuleTab = (typeof ruleTabs)[number]["value"];
const tabForRule = (rule: ScheduleExclusion): RuleTab =>
  rule.kind === "daily" || rule.kind === "weekly" ? rule.kind : "date";
const localDateTime = (value: Date) =>
  new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function newRule(kind: ScheduleExclusion["kind"]): ScheduleExclusion {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  const start = localDateTime(date);
  date.setDate(date.getDate() + 1);
  if (kind === "range") return { kind, start, end: localDateTime(date) };
  if (kind === "once") return { kind, at: start.slice(0, 11) + "09:00" };
  if (kind === "weekly") return { kind, weekdays: [6, 0], start: "00:00", end: "00:00" };
  return { kind, start: "22:00", end: "08:00" };
}

type ScheduleExclusionsProps = {
  value?: ScheduleExclusion[];
  onChange: (rules: ScheduleExclusion[]) => void;
  disabled?: boolean;
};

export function ScheduleExclusions({
  value = [],
  onChange,
  disabled,
  open,
  onOpenChange,
}: ScheduleExclusionsProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const summaryId = useId();
  const error = scheduleExclusionsError(value);
  return (
    <>
      <div className="schedule-exclusions-setting">
        <div className="schedule-exclusions-setting-row">
          <div>
            <span className="schedule-exclusions-setting-label">
              {translate("禁用时间", "Disable Time")}
            </span>
            <p id={summaryId} className="form-hint">
              {value.length
                ? translate("已设置 {0} 条规则", "{0} rules set", value.length)
                : translate("未设置，按原计划执行。", "ScheduleExclusions Not set, run as planned.")}
            </p>
          </div>
          <Button
            type="button"
            className="secondary"
            aria-label={translate("配置禁用时间", "Configure disable time")}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-describedby={summaryId}
            disabled={disabled}
            onClick={() => onOpenChange(true)}
          >
            {translate("配置规则", "Configure Rules")}
            <ChevronRight size={14} aria-hidden="true" />
          </Button>
        </div>
        {error && (
          <p className="schedule-exclusion-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <Modal
        title={translate("禁用时间", "Disable Time")}
        open={open}
        className="schedule-exclusions-modal"
        overlayClassName="schedule-exclusions-shade"
        onClose={() => onOpenChange(false)}
      >
        <ScheduleExclusionsEditor value={value} onChange={onChange} disabled={disabled} />
      </Modal>
    </>
  );
}

function ScheduleExclusionsEditor({ value = [], onChange, disabled }: ScheduleExclusionsProps) {
  const tabsId = useId();
  const container = useRef<HTMLFieldSetElement>(null);
  const invalidIndex = value.findIndex((rule) => scheduleExclusionsError([rule]));
  const [tab, setTab] = useState<RuleTab>(() => {
    const initial = value[invalidIndex >= 0 ? invalidIndex : 0];
    return initial ? tabForRule(initial) : "daily";
  });
  const [editing, setEditing] = useState<number | null>(invalidIndex >= 0 ? invalidIndex : null);
  const change = (index: number, rule: ScheduleExclusion) =>
    onChange(value.map((item, i) => (i === index ? rule : item)));
  const error = scheduleExclusionsError(value);
  const selectedTab = ruleTabs.find((item) => item.value === tab)!;
  const selectTab = (next: RuleTab) => {
    if (next !== tab) {
      setTab(next);
      setEditing(null);
    }
  };
  return (
    <fieldset
      className="schedule-exclusions"
      aria-label={translate("禁用规则", "Disable Rule")}
      disabled={disabled}
      ref={container}
    >
      <p className="form-hint">
        {translate(
          "可叠加多种类型，所有规则同时生效。命中任一规则时跳过自动执行，不补跑。",
          "All exclusion rules apply together. A scheduled run that matches any rule is skipped without a catch-up run.",
        )}
      </p>
      <div
        className="plugin-view-tabs schedule-exclusion-tabs"
        role="tablist"
        aria-label={translate("禁用规则类型", "Disable rule type")}
      >
        {ruleTabs.map((item, index) => {
          const count = value.filter((rule) => tabForRule(rule) === item.value).length;
          return (
            <Button
              key={item.value}
              type="button"
              id={`${tabsId}-${item.value}`}
              role="tab"
              aria-label={
                count > 0
                  ? translate("{0}，{1} 条规则", "{0}, {1} rules", item.label, count)
                  : undefined
              }
              aria-selected={tab === item.value}
              aria-controls={`${tabsId}-panel`}
              tabIndex={tab === item.value ? 0 : -1}
              disabled={disabled}
              onClick={() => selectTab(item.value)}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? ruleTabs.length - 1
                      : (index + (event.key === "ArrowRight" ? 1 : -1) + ruleTabs.length) %
                        ruleTabs.length;
                selectTab(ruleTabs[next].value);
                document.getElementById(`${tabsId}-${ruleTabs[next].value}`)?.focus();
              }}
            >
              {item.label}
              {count > 0 && (
                <span className="schedule-exclusion-count" aria-hidden="true">
                  {count}
                  {translate(" 条", " Threads")}
                </span>
              )}
            </Button>
          );
        })}
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} tabIndex={0}>
        {!value.some((rule) => tabForRule(rule) === tab) && (
          <p className="schedule-exclusions-empty">
            {value.length === 0
              ? translate("未设置，按原计划执行。", "ScheduleExclusions Not set, run as planned.")
              : translate(
                  "尚未添加{0}规则。",
                  "No {0} rules added yet",
                  selectedTab.label,
                )}
          </p>
        )}
        <div className="schedule-exclusion-list">
          {value.map((rule, index) => {
            if (tabForRule(rule) !== tab) return null;
            const recurring = rule.kind === "daily" || rule.kind === "weekly";
            const prefix = translate("禁用规则 {0}", "Disable rule {0}", index + 1);
            const remove = (
              <Button
                type="button"
                className="icon-button"
                aria-label={translate("删除{0}", "Delete {0}", prefix)}
                title={translate("删除规则", "Delete Rule")}
                onClick={() => {
                  onChange(value.filter((_, i) => i !== index));
                  setEditing((current) =>
                    current === index
                      ? null
                      : current !== null && current > index
                        ? current - 1
                        : current,
                  );
                  requestAnimationFrame(() =>
                    container.current
                      ?.querySelector<HTMLButtonElement>("[data-add-exclusion]")
                      ?.focus(),
                  );
                }}
              >
                <Trash2 size={14} />
              </Button>
            );
            if (editing !== index)
              return (
                <div
                  className="schedule-exclusion-compact"
                  key={index}
                  role="group"
                  aria-label={prefix}
                >
                  <Button
                    type="button"
                    className="schedule-exclusion-edit"
                    aria-label={translate("编辑{0}", "Edit {0}", prefix)}
                    aria-expanded={false}
                    data-edit-exclusion={index}
                    onClick={() => setEditing(index)}
                  >
                    <span>{scheduleExclusionText(rule, translate)}</span>
                    <Pencil size={13} aria-hidden="true" />
                  </Button>
                  {remove}
                </div>
              );
            return (
              <div className="schedule-exclusion-row" key={index} role="group" aria-label={prefix}>
                <div className="schedule-exclusion-heading">
                  <span className="schedule-exclusion-name">{prefix}</span>
                  {!recurring && (
                    <Select
                      label={translate("{0}日期类型", "{0} date type", prefix)}
                      value={rule.kind}
                      disabled={disabled}
                      options={[
                        { value: "range", label: translate("日期时间段", "Date time period") },
                        { value: "once", label: translate("指定时间点", "Specify a time point") },
                      ]}
                      onValueChange={(kind) => {
                        if (kind === "once" && rule.kind === "range")
                          change(index, { kind, at: rule.start });
                        else if (kind === "range" && rule.kind === "once")
                          change(index, {
                            kind,
                            start: rule.at,
                            end: localDateTime(new Date(new Date(rule.at).getTime() + 3600000)),
                          });
                      }}
                    />
                  )}
                  {recurring && (
                    <label className="schedule-exclusion-all-day">
                      <Input
                        type="checkbox"
                        checked={rule.start === rule.end}
                        onChange={(event) =>
                          change(index, {
                            ...rule,
                            start: event.target.checked ? "00:00" : "22:00",
                            end: event.target.checked ? "00:00" : "08:00",
                          })
                        }
                      />
                      {translate("全天", "All day.")}
                    </label>
                  )}
                  {remove}
                </div>
                {rule.kind === "weekly" && (
                  <div
                    className="schedule-weekdays"
                    role="group"
                    aria-label={translate("{0}星期", "{0} Week", prefix)}
                  >
                    {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                      <Button
                        key={day}
                        type="button"
                        aria-pressed={rule.weekdays.includes(day)}
                        onClick={() =>
                          change(index, {
                            ...rule,
                            weekdays: rule.weekdays.includes(day)
                              ? rule.weekdays.filter((d) => d !== day)
                              : [...rule.weekdays, day],
                          })
                        }
                      >
                        {translate(
                          "周{0}",
                          "Week {0}",
                          translate("日一二三四五六", "Schedule Exclusions · Monday to Friday")[day],
                        )}
                      </Button>
                    ))}
                  </div>
                )}
                {rule.kind === "once" ? (
                  <label>
                    {translate("跳过时间", "Skip Time")}
                    <DateTimePicker
                      label={translate("{0}时间点", "{0} time point", prefix)}
                      value={rule.at}
                      disabled={disabled}
                      onChange={(at) => change(index, { ...rule, at })}
                    />
                  </label>
                ) : (
                  (!recurring || rule.start !== rule.end) && (
                    <div className="form-row">
                      <label>
                        {translate("开始时间", "Start Time ")}
                        {recurring ? (
                          <TimePicker
                            label={translate("{0}开始时间", "{0} Start", prefix)}
                            value={rule.start}
                            onChange={(start) => change(index, { ...rule, start })}
                          />
                        ) : (
                          <DateTimePicker
                            label={translate("{0}开始时间", "{0} Start", prefix)}
                            value={rule.start}
                            disabled={disabled}
                            onChange={(start) => change(index, { ...rule, start })}
                          />
                        )}
                      </label>
                      <label>
                        {translate("结束时间", "End Time ")}
                        {recurring ? (
                          <TimePicker
                            label={translate("{0}结束时间", "{0} End", prefix)}
                            value={rule.end}
                            onChange={(end) => change(index, { ...rule, end })}
                          />
                        ) : (
                          <DateTimePicker
                            label={translate("{0}结束时间", "{0} End", prefix)}
                            value={rule.end}
                            disabled={disabled}
                            onChange={(end) => change(index, { ...rule, end })}
                          />
                        )}
                      </label>
                    </div>
                  )
                )}
                <p className="form-hint">
                  {rule.kind === "once"
                    ? translate("跳过所选时间所在的一分钟。", "Skip the chosen minute.")
                    : recurring
                      ? rule.start === rule.end
                        ? translate(
                            "所选日期全天不自动执行。",
                            "The selected date is not performed automatically on a full day basis.",
                          )
                        : rule.start > rule.end
                          ? translate(
                              "跨午夜时段，结束时间为次日；每周规则按开始日计算。",
                              "Cross midnight, end time is the next day; weekly rules are calculated based on the start day.",
                            )
                          : translate(
                              "含开始时间，不含结束时间。",
                              "Includes start time and does not include end time.",
                            )
                      : translate(
                          "含开始时间，不含结束时间；跳过整天可设为当天 00:00 至次日 00:00。",
                          "Starts with a time, does not end with a time. Skipping the entire day can be set to 00:00 to 00:00 the next day.",
                        )}
                </p>
              </div>
            );
          })}
        </div>
        <Button
          type="button"
          className="secondary schedule-exclusion-add"
          aria-label={translate("添加{0}规则", "Add {0} rule", selectedTab.label)}
          data-add-exclusion
          disabled={disabled || value.length >= 20}
          onClick={() => {
            onChange([...value, newRule(tab === "date" ? "range" : tab)]);
            setEditing(value.length);
          }}
        >
          <Plus size={14} />
          {translate("添加规则", "Add Rule")}
        </Button>
      </div>
      {error && (
        <p className="schedule-exclusion-error" role="alert">
          {error}
          {invalidIndex >= 0 && (
            <Button
              type="button"
              className="text-button"
              onClick={() => {
                setTab(tabForRule(value[invalidIndex]));
                setEditing(invalidIndex);
                requestAnimationFrame(() =>
                  container.current
                    ?.querySelector<HTMLButtonElement>(`[role="tab"][aria-selected="true"]`)
                    ?.focus(),
                );
              }}
            >
              {translate("查看并编辑", "View and Edit")}
            </Button>
          )}
        </p>
      )}
      <p className="form-hint">
        {translate(
          "修改随“保存任务”生效。时间使用执行电脑的时区，最多 20 条规则；手动“立即运行”仍可使用。",
          "Changes take effect with saving tasks. Time uses the execution computer's time zone, up to 20 rules; manual \"run now\" can still be used.",
        )}
      </p>
    </fieldset>
  );
}
