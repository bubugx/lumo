use super::*;
use chrono::{Datelike, Days, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};

const MINUTE: i64 = 60_000;
const TIMING: &[&str] = &[
    "frequency",
    "time",
    "intervalMinutes",
    "weekdays",
    "monthDay",
    "exclusions",
];

fn clock(value: &Value) -> Result<NaiveTime, String> {
    let text = value.as_str().ok_or("缺少时间")?;
    NaiveTime::parse_from_str(text, "%H:%M")
        .ok()
        .filter(|time| time.format("%H:%M").to_string() == text)
        .ok_or("时间需采用 HH:mm 格式".into())
}

fn local_stamp(value: &Value) -> Result<i64, String> {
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

enum Exclusion<'a> {
    Range(i64, i64),
    Clock(NaiveTime, NaiveTime, Option<&'a Vec<Value>>),
}
fn exclusions(value: &Value) -> Result<Vec<Exclusion<'_>>, String> {
    let mut rules = Vec::new();
    for rule in value.as_array().into_iter().flatten() {
        let kind = required(rule, "kind")?;
        let expected = match kind {
            "once" => &["kind", "at"][..],
            "weekly" => &["kind", "start", "end", "weekdays"][..],
            _ => &["kind", "start", "end"][..],
        };
        if rule
            .as_object()
            .unwrap()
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

fn excluded_until(rules: &[Exclusion<'_>], at: i64) -> Option<i64> {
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
        return Ok(after + interval * MINUTE);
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

fn next_occurrence(value: &Value, after: i64) -> Result<i64, String> {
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
            next + ((end - next + span - 1) / span).max(1) * span
        } else {
            next_calendar(value, end - 1)?
        };
    }
    Err("未找到符合禁用规则的未来执行时间".into())
}

fn summary(schedule: &Value) -> Value {
    json!({"id":schedule["id"],"name":schedule["name"],"frequency":schedule["frequency"],
        "time":schedule["time"],"enabled":schedule["enabled"],"nextRun":schedule["nextRun"]})
}

fn view(schedule: &Value) -> Value {
    let mut result = summary(schedule);
    for field in [
        "prompt",
        "workspaceId",
        "agentId",
        "profileId",
        "nativeModel",
        "reasoningEffort",
        "permissionMode",
        "outputTarget",
        "notificationChannelIds",
        "mentionIds",
    ]
    .into_iter()
    .chain(TIMING.iter().copied())
    {
        if let Some(value) = schedule.get(field) {
            result[field] = value.clone();
        }
    }
    result["revision"] = json!(host_store::fingerprint(schedule));
    result["timezone"] = json!(Local::now().format("%Z").to_string());
    result["runs"] = json!(entries(schedule,"runs").take(50).map(|run|json!({
        "id":run["id"],"sessionId":run["sessionId"],"status":run["status"],"started":run["started"],
        "dispatchState":run["dispatchState"],"resultAvailable":run["result"].is_object()
    })).collect::<Vec<_>>());
    result
}

fn change(
    db: &rusqlite::Connection,
    snapshot: &Value,
    source: &str,
    agent: Option<&Value>,
    schedule_id: &str,
    method: &str,
    args: &Value,
    now: i64,
) -> Result<(Edit, Value), String> {
    let old = record(snapshot, "schedules", &json!(schedule_id));
    let mut value = if method == "schedule_create" {
        if old.is_some() {
            return Err("计划 ID 已存在，请读取原计划".into());
        }
        let session = record(snapshot, "sessions", &json!(source)).ok_or("来源会话不存在")?;
        let executor = agent.unwrap_or(session);
        let mut schedule = json!({"id":schedule_id,"createdAt":now,"updatedAt":now,"enabled":true,"runs":[],
            "workspaceId":session["workspaceId"].as_str().unwrap_or(""),"permissionMode":"ask",
            "time":"","intervalMinutes":60,"outputTarget":"result","profileId":executor["profileId"].as_str().unwrap_or("")});
        for field in ["agentId", "nativeModel", "reasoningEffort"] {
            if let Some(value) = executor.get(field) {
                schedule[field] = value.clone();
            }
        }
        for (field, value) in args.as_object().unwrap() {
            if !matches!(field.as_str(), "requestId" | "commandId") {
                schedule[field] = value.clone();
            }
        }
        if agent.is_some() {
            schedule["createdBySessionId"] = json!(source);
        }
        schedule
    } else {
        let schedule = old.ok_or("计划不存在")?;
        check_revision(schedule, args)?;
        schedule.clone()
    };
    if method == "schedule_delete" {
        if entries(&value, "runs")
            .any(|r| r["dispatchState"] == "unknown" || r["dispatchState"] == "starting")
        {
            return Err("计划有待核对的执行，核对后可删除".into());
        }
        for session in entries(snapshot, "sessions").filter(|s| s["scheduleId"] == schedule_id) {
            if busy(db, session)? {
                return Err("计划仍在执行或排队，请先停止".into());
            }
        }
        return Ok((
            Edit::Change(Change {
                collection: Collection::Schedules,
                id: schedule_id.into(),
                value: Value::Null,
            }),
            json!({"deleted":true}),
        ));
    }
    if method == "schedule_update" {
        match (args["enabled"].as_bool(), args["patch"].as_object()) {
            (Some(enabled), None) => value["enabled"] = json!(enabled),
            (None, Some(patch)) if !patch.is_empty() => {
                value.as_object_mut().unwrap().extend(patch.clone())
            }
            _ => return Err("请分开修改计划内容和启停状态".into()),
        }
    }
    if value["enabled"] == true || args["patch"].is_object() {
        value["name"] = json!(name(&value, "name", 160)?);
        if value["prompt"]
            .as_str()
            .is_none_or(|text| text.trim().is_empty() || text.contains('\0'))
        {
            return Err("请填写计划指令".into());
        }
        let agent = record(snapshot, "agents", &value["agentId"]).ok_or("计划执行器已移除")?;
        if value["profileId"].as_str().is_some_and(|id| !id.is_empty())
            && (agent["protocol"] == "acp"
                || record(snapshot, "profiles", &value["profileId"]).is_none())
        {
            return Err("计划模型配置不可用".into());
        }
        if value["workspaceId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
            && record(snapshot, "workspaces", &value["workspaceId"])
                .is_none_or(|p| p["hidden"] == true)
        {
            return Err("计划执行项目已移除或归档".into());
        }
    }
    let enabling = value["enabled"] == true && old.is_some_and(|old| old["enabled"] != true);
    let calendar_changed = old.is_none_or(|old| {
        TIMING
            .iter()
            .filter(|field| **field != "exclusions")
            .any(|field| old[*field] != value[*field])
    });
    let recalculating =
        calendar_changed || old.is_some_and(|old| old["exclusions"] != value["exclusions"]);
    if enabling || recalculating {
        let next = if enabling && !recalculating && value["frequency"] == "once" {
            let next = (value["nextRun"].as_i64().unwrap_or(0).max(now + MINUTE) + MINUTE - 1)
                / MINUTE
                * MINUTE;
            if excluded_until(&exclusions(&value["exclusions"])?, next).is_some() {
                return Err("执行时间落在禁用时间内".into());
            }
            value["time"] = json!(Utc
                .timestamp_millis_opt(next)
                .single()
                .ok_or("日期无效")?
                .with_timezone(&Local)
                .format("%Y-%m-%dT%H:%M")
                .to_string());
            next
        } else {
            let after = old
                .filter(|_| !calendar_changed && value["frequency"] == "interval")
                .and_then(|old| old["nextRun"].as_i64())
                .filter(|next| *next > now)
                .map_or(now, |next| {
                    next - value["intervalMinutes"].as_i64().unwrap_or(0) * MINUTE
                });
            next_occurrence(&value, after)?
        };
        if next <= now {
            return Err("请选择有效的未来执行时间".into());
        }
        value["nextRun"] = json!(next);
        value.as_object_mut().unwrap().remove("lastTriggeredAt");
    }
    value["updatedAt"] = json!(now);
    let result = view(&value);
    Ok((
        Edit::Change(Change {
            collection: Collection::Schedules,
            id: schedule_id.into(),
            value,
        }),
        result,
    ))
}

pub(super) async fn dispatch(
    context: &Context,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    if matches!(method, "schedule_list" | "schedule_get") {
        let snapshot = context.snapshot().await?;
        if method == "schedule_get" {
            return record(&snapshot, "schedules", &args["id"])
                .map(view)
                .ok_or("计划不存在".into());
        }
        let mut result = page_of(entries(&snapshot, "schedules").map(summary), args);
        result["timezone"] = json!(Local::now().format("%Z").to_string());
        return Ok(result);
    }
    let source = context.lineage.session_id.clone();
    let run = if context.lineage.run_id.is_some() {
        Some(context.run().await?)
    } else {
        None
    };
    let stable = if let Some(run) = &run {
        json!({"agent":run.request.agent.id,"account":run.request.agent.instance_id,"requestId":args["requestId"]})
    } else {
        json!({"caller":context.caller,"session":source,"requestId":args["requestId"]})
    };
    let agent = run.as_ref().map(|run| {
        json!({
            "agentId":run.request.agent.id,"profileId":run.request.profile.as_ref().map(|p|&p.id),
            "nativeModel":run.request.native_model,"reasoningEffort":run.request.reasoning_effort
        })
    });
    let id = if method == "schedule_create" {
        format!("agent-plan-{}", host_store::fingerprint(&stable))
    } else {
        required(args, "id")?.to_owned()
    };
    let input = args.clone();
    let tool = method.to_owned();
    edit(context, "schedules", method, args, move |db, snapshot| {
        change(
            db,
            snapshot,
            &source,
            agent.as_ref(),
            &id,
            &tool,
            &input,
            host_store::now() as i64,
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_creator_is_recorded_from_the_run_and_preserved_on_edit() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let now = 1_800_000_000_000;
        let agent = json!({"agentId":"executor"});
        let mut snapshot = json!({
            "sessions":[{"id":"concierge","agentId":"executor"}],"agents":[{"id":"executor"}]
        });
        let create = json!({
            "requestId":"inspect","name":"巡检","prompt":"检查项目",
            "frequency":"interval","intervalMinutes":15
        });
        let create_plan = |run| {
            let (Edit::Change(plan), _) = change(
                &db,
                &snapshot,
                "concierge",
                run,
                "plan",
                "schedule_create",
                &create,
                now,
            )
            .unwrap() else {
                panic!("expected a schedule change")
            };
            plan.value
        };
        assert!(create_plan(None).get("createdBySessionId").is_none());
        let plan = create_plan(Some(&agent));
        assert_eq!(plan["createdBySessionId"], "concierge");
        snapshot["schedules"] = json!([plan]);
        let rename = json!({
            "revision":host_store::fingerprint(&plan),"patch":{"name":"每日巡检"}
        });
        let (Edit::Change(updated), _) = change(
            &db,
            &snapshot,
            "other",
            None,
            "plan",
            "schedule_update",
            &rename,
            now + 1,
        )
        .unwrap() else {
            panic!("expected a schedule change")
        };
        assert_eq!(updated.value["createdBySessionId"], "concierge");
        assert_eq!(updated.value["createdAt"], now);
    }

    #[test]
    fn editing_exclusions_preserves_the_pending_interval_cadence() {
        let now = local_stamp(&json!("2026-12-21T11:00")).unwrap();
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let schedule = json!({"id":"plan","name":"巡检","prompt":"检查项目","enabled":true,
            "agentId":"agent","frequency":"interval","intervalMinutes":15,"nextRun":now + 5 * MINUTE});
        let snapshot = json!({"schedules":[schedule],"agents":[{"id":"agent"}]});
        let args = json!({"revision":host_store::fingerprint(&schedule),"patch":{"exclusions":[
            {"kind":"once","at":"2026-12-21T11:05"}
        ]}});
        let (_, updated) = change(
            &db,
            &snapshot,
            "source",
            None,
            "plan",
            "schedule_update",
            &args,
            now,
        )
        .unwrap();
        assert_eq!(updated["nextRun"], now + 20 * MINUTE);
    }

    #[test]
    fn recurrence_skips_ranges_preserves_interval_and_checks_calendar() {
        let now = local_stamp(&json!("2026-12-21T11:00")).unwrap();
        let task = json!({"frequency":"interval","intervalMinutes":15,"exclusions":[
            {"kind":"range","start":"2026-12-21T11:10","end":"2026-12-21T11:40"}
        ]});
        assert_eq!(next_occurrence(&task, now).unwrap(), now + 45 * MINUTE);
        let task = json!({"frequency":"weekly","time":"01:00","weekdays":[1],"exclusions":[
            {"kind":"weekly","weekdays":[0],"start":"23:00","end":"06:00"}
        ]});
        assert!(next_occurrence(&task, now).is_err());
        let task = json!({"frequency":"monthly","time":"09:00","monthDay":31});
        let feb = local_stamp(&json!("2027-02-01T12:00")).unwrap();
        assert_eq!(
            next_occurrence(&task, feb).unwrap(),
            local_stamp(&json!("2027-02-28T09:00")).unwrap()
        );
        assert!(next_occurrence(&json!({"frequency":"daily","time":"25:00"}), now).is_err());
    }
}
