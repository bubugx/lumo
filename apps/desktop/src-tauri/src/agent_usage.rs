//! Provider usage is reported, never inferred from text length or context occupancy.
use serde_json::{json, Value};

pub fn codex_tokens(p: &Value) -> Option<Value> {
    let total = &p["tokenUsage"]["total"];
    let input = total["inputTokens"].as_u64()?;
    let output = total["outputTokens"].as_u64()?;
    Some(
        json!({"scope":"thread","scopeId":p["threadId"].as_str()?,"source":"codex",
        "inputTokens":input,"outputTokens":output,"totalTokens":total["totalTokens"].as_u64().unwrap_or(input.saturating_add(output)),
        "cachedInputTokens":total["cachedInputTokens"],"cacheWriteInputTokens":total["cacheWriteInputTokens"],
        "reasoningOutputTokens":total["reasoningOutputTokens"],"contextWindow":p["tokenUsage"]["modelContextWindow"],"contextUsed":p["tokenUsage"]["last"]["inputTokens"]}),
    )
}
pub fn claude_tokens(v: &Value, run_id: &str) -> Option<Value> {
    let u = &v["usage"];
    let input = u["input_tokens"].as_u64()?;
    let output = u["output_tokens"].as_u64()?;
    let cached = u["cache_read_input_tokens"].as_u64();
    let write = u["cache_creation_input_tokens"].as_u64();
    let input = input
        .saturating_add(cached.unwrap_or(0))
        .saturating_add(write.unwrap_or(0));
    Some(
        json!({"scope":"run","scopeId":run_id,"source":"claude","inputTokens":input,"outputTokens":output,
        "totalTokens":input.saturating_add(output),"cachedInputTokens":cached,"cacheWriteInputTokens":write,"costUsd":v["total_cost_usd"]}),
    )
}
pub fn acp_context(v: &Value, run_id: &str) -> Option<Value> {
    // ACP usage_update.used is context occupancy, not billed/lifetime tokens.
    Some(
        json!({"scope":"context","scopeId":run_id,"source":"acp","contextUsed":v["used"].as_u64()?,"contextWindow":v["size"].as_u64()?}),
    )
}
pub fn codex_limits(v: &Value) -> Value {
    let buckets: Vec<&Value> = v["rateLimitsByLimitId"]
        .as_object()
        .filter(|b| !b.is_empty())
        .map(|b| b.values().collect())
        .unwrap_or_else(|| {
            if v["rateLimits"].is_object() {
                vec![&v["rateLimits"]]
            } else {
                vec![]
            }
        });
    let limits: Vec<Value> = buckets.into_iter().map(|b| {
        let window = |name: &str| -> Value {
            let w = &b[name];
            let Some(used) = w["usedPercent"].as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 100.0) else {return Value::Null;};
            json!({"usedPercent":used,"windowDurationMins":w["windowDurationMins"],"resetsAt":w["resetsAt"]})
        };
        json!({"id":b["limitId"],"name":b["limitName"],"primary":window("primary"),"secondary":window("secondary"),
            "credits":if b["credits"].is_object(){json!({"hasCredits":b["credits"]["hasCredits"],"unlimited":b["credits"]["unlimited"],"balance":b["credits"]["balance"]})}else{Value::Null},
            "spendControlReached":b["spendControlReached"],"planType":b["planType"]})
    }).collect();
    json!({"source":"codex","limits":limits,"ordinaryUsageAllowed":v["ordinaryUsageAllowed"]})
}
pub fn claude_limits(v: &Value) -> Value {
    // get_usage uses percent (0..100); stream events use fractions (0..1).
    // Keep those paths separate to avoid a misleading 100x quota display.
    let mut limits = Vec::new();
    if v["rate_limits_available"] == true {
        for (id, label, minutes) in [
            ("five_hour", "五小时额度", 300),
            ("seven_day", "七天额度", 10080),
        ] {
            let window = &v["rate_limits"][id];
            if let Some(used) = window["utilization"]
                .as_f64()
                .filter(|n| n.is_finite() && *n >= 0.0 && *n <= 100.0)
            {
                limits.push(json!({"id":id,"name":label,"primary":{"usedPercent":used,"windowDurationMins":minutes,"resetsAt":window["resets_at"]}}));
            }
        }
        // Model-scoped windows are optional and may vary by account. Expose
        // only explicitly named, measured windows, never invented balances.
        if let Some(windows) = v["rate_limits"]["model_scoped"].as_array() {
            for window in windows {
                if let (Some(name), Some(used)) = (
                    window["display_name"].as_str(),
                    window["utilization"]
                        .as_f64()
                        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= 100.0),
                ) {
                    limits.push(json!({"id":format!("model:{}",name),"name":name,"primary":{"usedPercent":used,"resetsAt":window["resets_at"]}}));
                }
            }
        }
    }
    json!({"source":"claude","limits":limits,"available":v["rate_limits_available"]==true,"reason":if v["rate_limits_available"]==false{"当前认证方式不提供订阅额度窗口；API Key 用量请在对应服务商查看。"}else{""}})
}
pub fn claude_stream_limit(v: &Value) -> Option<Value> {
    let info = &v["rate_limit_info"];
    let id = info["rateLimitType"]
        .as_str()
        .or(info["rate_limit_type"].as_str())?;
    let (name, minutes) = match id {
        "five_hour" => ("五小时额度", 300),
        "seven_day" => ("七天额度", 10080),
        _ => return None,
    };
    let used = info["utilization"]
        .as_f64()
        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= 1.0)?
        * 100.0;
    Some(
        json!({"source":"claude","limits":[{"id":id,"name":name,"primary":{"usedPercent":used,"windowDurationMins":minutes,"resetsAt":info.get("resetsAt").or(info.get("resets_at"))}}],"partial":true}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counts_cached_tokens_once_and_rejects_missing_usage() {
        let c=claude_tokens(&json!({"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":20,"cache_creation_input_tokens":3},"total_cost_usd":0.1}),"r").unwrap();
        assert_eq!(c["inputTokens"], 33);
        assert_eq!(c["totalTokens"], 38);
        assert!(claude_tokens(&json!({}), "r").is_none());
        let c=codex_tokens(&json!({"threadId":"t","tokenUsage":{"total":{"inputTokens":100,"outputTokens":20,"cachedInputTokens":80,"reasoningOutputTokens":5},"last":{"inputTokens":75}}})).unwrap();
        assert_eq!(c["totalTokens"], 120);
        assert_eq!(c["contextUsed"], 75);
        let c = acp_context(&json!({"used":100,"size":1000}), "r").unwrap();
        assert!(c.get("totalTokens").is_none());
    }
    #[test]
    fn claude_differentiates_missing_cache_counts_from_zero() {
        let usage = json!({"usage":{"input_tokens":10,"output_tokens":5}});
        let missing = claude_tokens(&usage, "r").unwrap();
        assert_eq!(missing["inputTokens"], 10);
        assert!(missing["cachedInputTokens"].is_null());
        assert!(missing["cacheWriteInputTokens"].is_null());
        let reported = claude_tokens(
            &json!({"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":3}}),
            "r",
        ).unwrap();
        assert_eq!(reported["inputTokens"], 13);
        assert_eq!(reported["cachedInputTokens"], 0);
        assert_eq!(reported["cacheWriteInputTokens"], 3);
    }
    #[test]
    fn quota_preserves_unknown_and_filters_account_identity() {
        let v = codex_limits(
            &json!({"accountId":"private","ordinaryUsageAllowed":false,"rateLimits":{"primary":{"usedPercent":80,"resetsAt":123},"credits":{"balance":"5.00","unlimited":false}}}),
        );
        assert_eq!(v["limits"][0]["primary"]["usedPercent"], 80.0);
        assert_eq!(v["limits"][0]["secondary"], Value::Null);
        assert!(!v.to_string().contains("private"));
        assert_eq!(v["ordinaryUsageAllowed"], false);
        assert_eq!(codex_limits(&json!({}))["limits"], json!([]));
    }
    #[test]
    fn claude_percent_and_stream_fraction_are_distinct_and_unavailable_is_not_zero() {
        let usage = claude_limits(
            &json!({"rate_limits_available":true,"account":"private","rate_limits":{"five_hour":{"utilization":25.5,"resets_at":"2026-11-07T18:00:00Z"},"seven_day":{"utilization":101}}}),
        );
        assert_eq!(usage["limits"].as_array().unwrap().len(), 1);
        assert_eq!(usage["limits"][0]["primary"]["usedPercent"], 25.5);
        assert!(!usage.to_string().contains("private"));
        assert_eq!(
            claude_limits(&json!({"rate_limits_available":false}))["limits"],
            json!([])
        );
        let stream=claude_stream_limit(&json!({"rate_limit_info":{"rateLimitType":"five_hour","utilization":0.255,"resetsAt":123}})).unwrap();
        assert_eq!(stream["limits"][0]["primary"]["usedPercent"], 25.5);
        assert_eq!(stream["partial"], true);
        assert!(claude_stream_limit(
            &json!({"rate_limit_info":{"rateLimitType":"unknown","utilization":0.5}})
        )
        .is_none());
    }
}
