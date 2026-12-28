use chrono::{Datelike, Days, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use serde_json::Value;

pub(crate) const MINUTE: i64 = 60_000;
fn clock(value: &Value) -> Result<NaiveTime, String> {
    let text = value.as_str().ok_or("缺少时间")?;
    NaiveTime::parse_from_str(text, "%H:%M")
        .ok()
        .filter(|time| time.format("%H:%M").to_string() == text)
        .ok_or("时间需采用 HH:mm 格式".into())
}

pub(crate) fn local_stamp(value: &Value) -> Result<i64, String> {
    value
        .as_str()
        .and_then(|value| {
            let text = value.replace(' ', "T");
            NaiveDateTime::parse_from_str(&text, "%Y-%m-%dT%H:%M")
                .ok()
                .filter(|time| time.format("%Y-%m-%dT%H:%M").to_string() == text)
                .and_then(|time| Local.from_local_datetime(&time).earliest())
        })
        .map(|time| time.timestamp_millis())
        .ok_or("请选择有效的本地日期和时间".into())
}

fn calendar_clock(day: NaiveDate, time: NaiveTime) -> Option<i64> {
    let local = day.and_time(time);
    Local
        .from_local_datetime(&local)
        .earliest()
        .map(|t| t.timestamp_millis())
        .or_else(|| {
            // Match the browser's behavior for a clock time skipped by DST.
            let before = local.checked_sub_signed(chrono::Duration::hours(24))?;
            let offset = Local.offset_from_local_datetime(&before).earliest()?;
            offset
                .from_local_datetime(&local)
                .single()
                .map(|t| t.timestamp_millis())
        })
}

fn weekday_list(value: &Value) -> Result<&Vec<Value>, String> {
    value
        .as_array()
        .filter(|days| {
            !days.is_empty()
                && days.len() <= 7
                && days
                    .iter()
                    .all(|day| day.as_u64().is_some_and(|day| day <= 6))
        })
        .ok_or("请至少选择一个有效的星期".into())
}

pub(crate) enum Exclusion<'a> {
    Range(i64, i64),
    Clock(NaiveTime, NaiveTime, Option<&'a Vec<Value>>),
}
pub(crate) fn exclusions(value: &Value) -> Result<Vec<Exclusion<'_>>, String> {
    let mut rules = Vec::new();
    if value.is_null() {
        return Ok(rules);
    }
    let input = value
        .as_array()
        .filter(|rules| rules.len() <= 100)
        .ok_or("禁用规则无效")?;
    for rule in input {
        let rule_object = rule.as_object().ok_or("禁用规则无效")?;
        let kind = required(rule, "kind")?;
        let expected = match kind {
            "once" => &["kind", "at"][..],
            "weekly" => &["kind", "start", "end", "weekdays"][..],
            _ => &["kind", "start", "end"][..],
        };
        if rule_object
            .keys()
            .any(|key| !expected.contains(&key.as_str()))
        {
            return Err("禁用规则包含未支持的字段".into());
        }
        rules.push(match kind {
            "once" => {
                let at = local_stamp(&rule["at"])?;
                Exclusion::Range(at, at + MINUTE)
            }
            "range" => {
                let start = local_stamp(&rule["start"])?;
                let end = local_stamp(&rule["end"])?;
                if end <= start {
                    return Err("禁用时间结束需晚于开始".into());
                }
                Exclusion::Range(start, end)
            }
            "daily" | "weekly" => Exclusion::Clock(
                clock(&rule["start"])?,
                clock(&rule["end"])?,
                if kind == "weekly" {
                    Some(weekday_list(&rule["weekdays"])?)
                } else {
                    None
                },
            ),
            _ => return Err("未知禁用规则".into()),
        });
    }
    Ok(rules)
}

pub(crate) fn excluded_until(rules: &[Exclusion<'_>], at: i64) -> Option<i64> {
    let date = Local.timestamp_millis_opt(at).single()?;
    rules
        .iter()
        .filter_map(|rule| match rule {
            Exclusion::Range(start, end) => (*start <= at && at < *end).then_some(*end),
            Exclusion::Clock(start, end, days) => {
                let day = date.weekday().num_days_from_sunday();
                let uses = |day| days.is_none_or(|days| days.iter().any(|value| value == day));
                let time = date.time();
                let offset = if start == end && uses(day) {
                    1
                } else if start < end && uses(day) && *start <= time && time < *end {
                    0
                } else if start > end && uses(day) && *start <= time {
                    1
                } else if start > end && uses((day + 6) % 7) && time < *end {
                    0
                } else {
                    return None;
                };
                let finish = if start == end { NaiveTime::MIN } else { *end };
                let day = date.date_naive().checked_add_days(Days::new(offset))?;
                if let Some(later) = Local.from_local_datetime(&day.and_time(finish)).latest() {
                    let earlier = calendar_clock(day, finish)?;
                    return Some(if earlier > at {
                        earlier
                    } else {
                        later.timestamp_millis()
                    });
                }
                calendar_clock(day, finish)
            }
        })
        .filter(|end| *end > at)
        .max()
}

fn next_calendar(value: &Value, after: i64) -> Result<i64, String> {
    let frequency = required(value, "frequency")?;
    if frequency == "once" {
        return local_stamp(&value["time"]);
    }
    if frequency == "interval" {
        let interval = value["intervalMinutes"]
            .as_i64()
            .filter(|m| (1..=525600).contains(m))
            .ok_or("间隔须为 1–525600 分钟")?;
        return after
            .checked_add(interval * MINUTE)
            .ok_or("执行日期超出范围".into());
    }
    let time = clock(&value["time"])?;
    let date = Local
        .timestamp_millis_opt(after)
        .single()
        .ok_or("起始时间无效")?
        .date_naive();
    let weekdays = if frequency == "weekly" {
        Some(weekday_list(&value["weekdays"])?)
    } else {
        None
    };
    let month_day = if frequency == "monthly" {
        Some(
            value["monthDay"]
                .as_u64()
                .filter(|d| (1..=31).contains(d))
                .ok_or("请指定每月日期")? as u32,
        )
    } else {
        None
    };
    for offset in 0..=32 {
        let day = date
            .checked_add_days(Days::new(offset))
            .ok_or("日历日期超出范围")?;
        let weekday = day.weekday().num_days_from_sunday();
        let allowed = match frequency {
            "daily" => true,
            "weekdays" => weekday != 0 && weekday != 6,
            "weekly" => weekdays.unwrap().iter().any(|day| day == weekday),
            "monthly" => {
                day.day() == month_day.unwrap()
                    || (day.day() < month_day.unwrap()
                        && day
                            .succ_opt()
                            .is_some_and(|next| next.month() != day.month()))
            }
            _ => return Err("定时频率无效".into()),
        };
        if allowed {
            if let Some(next) = calendar_clock(day, time).filter(|next| *next > after) {
                return Ok(next);
            }
        }
    }
    Err("没有可用的执行日期".into())
}

pub(crate) fn next_occurrence(value: &Value, after: i64) -> Result<i64, String> {
    let rules = exclusions(&value["exclusions"])?;
    let mut next = next_calendar(value, after)?;
    // Same bound as the desktop recurrence calculator.
    for _ in 0..4096 {
        let Some(end) = excluded_until(&rules, next) else {
            return Ok(next);
        };
        if value["frequency"] == "once" {
            break;
        }
        next = if value["frequency"] == "interval" {
            let span = value["intervalMinutes"].as_i64().unwrap() * MINUTE;
            next.checked_add(((end - next + span - 1) / span).max(1) * span)
                .ok_or("执行日期超出范围")?
        } else {
            next_calendar(value, end - 1)?
        };
    }
    Err("未找到符合禁用规则的未来执行时间".into())
}

pub(crate) fn next_after_trigger(schedule: &Value, due: i64, now: i64) -> Result<i64, String> {
    let blocked = {
        let rules = exclusions(&schedule["exclusions"])?;
        excluded_until(&rules, due).is_some() || excluded_until(&rules, now).is_some()
    };
    if blocked && schedule["frequency"] == "interval" {
        let interval = schedule["intervalMinutes"]
            .as_i64()
            .filter(|interval| (1..=525600).contains(interval))
            .ok_or("执行间隔无效")?;
        let span = interval * MINUTE;
        return next_occurrence(schedule, due + (now - due) / span * span);
    }
    next_occurrence(schedule, now)
}

fn required<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value[field]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("缺少 {field}"))
}
