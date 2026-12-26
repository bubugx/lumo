use super::*;
use crate::notifications::{Channel, Notice, Notifications};

pub(super) fn tools() -> Vec<Value> {
    vec![
        spec("notification_channel_list", "查询已配置的通知渠道及凭据配置状态。", page(), &[], true),
        spec("notification_channel_get", "查询一个通知渠道和接收目标，凭据仅显示是否已配置。", json!({"id":id()}), &["id"], true),
        spec("notification_channel_save", "保存出站通知渠道。config 的同名凭据省略时保留已保存值。支持微信、飞书、企业微信、钉钉、Slack、Telegram、QQ、Webhook 和 ntfy。", json!({"commandId":id(),"channel":{"type":"object","properties":{"id":id(),"name":{"type":"string","minLength":1,"maxLength":120},"enabled":{"type":"boolean"},"kind":{"enum":["wechat","feishu","wecom","dingtalk","slack","telegram","qq","qq-onebot","webhook","ntfy"]},"config":{"type":"object","description":"按渠道使用 webhookUrl、secret、token、chatId、threadId、appId、appSecret、targetType、targetId 等字段。"}},"required":["id","name","kind","enabled","config"],"additionalProperties":false}}), &["commandId","channel"], false),
        spec("notification_channel_delete", "删除通知渠道的本机配置。", json!({"commandId":id(),"id":id()}), &["commandId","id"], false),
        spec("notification_channel_test", "向指定已启用渠道发送一条测试通知。", json!({"commandId":id(),"id":id()}), &["commandId","id"], false),
        spec("notification_send", "向指定渠道发送通知，使用 commandId 核对派发回执，重试复用原参数。", json!({
            "commandId":id(),"channelIds":{"type":"array","minItems":1,"maxItems":20,"items":id()},
            "title":{"type":"string","minLength":1,"maxLength":300},
            "text":{"type":"string","maxLength":16000}
        }), &["commandId","channelIds","title","text"], false),
    ]
}

pub(super) fn review(tool: &str, args: &Value) -> Value {
    if tool == "notification_channel_save" {
        let channel = &args["channel"];
        return json!({"id":channel["id"],"name":channel["name"],"kind":channel["kind"],"enabled":channel["enabled"]});
    }
    args.clone()
}

pub(super) async fn dispatch(context: &Context, tool: &str, args: &Value) -> Result<Value, String> {
    let state = context.app.state::<Notifications>();
    let channels = || async {
        let channels = state.public_channels().await?;
        Ok::<_, String>(
            std::iter::once(
                json!({"id":"system","name":"系统通知","kind":"system","enabled":true}),
            )
            .chain(channels.into_iter().map(|channel| json!(channel)))
            .collect::<Vec<_>>(),
        )
    };
    match tool {
        "notification_channel_list" => Ok(page_of(channels().await?.into_iter(), args)),
        "notification_channel_get" => channels()
            .await?
            .into_iter()
            .find(|channel| channel["id"] == args["id"])
            .ok_or("通知渠道不存在".into()),
        "notification_channel_save" => {
            let channel: Channel =
                serde_json::from_value(args["channel"].clone()).map_err(|_| "通知渠道字段无效")?;
            host_store::valid_id(&channel.id)?;
            Ok(json!(state.save_outbound(channel).await?))
        }
        "notification_channel_delete" => {
            let id = required(args, "id")?;
            if id == "system" {
                return Err("系统通知为内置渠道".into());
            }
            state.public_delete(id).await?;
            Ok(json!({"id":id,"deleted":true}))
        }
        "notification_channel_test" | "notification_send" => {
            let locale = crate::language::current_locale(&context.app);
            let (ids, notice) = if tool == "notification_channel_test" {
                (
                    vec![required(args, "id")?.to_owned()],
                    Notice {
                        title: locale
                            .text("Lumo · 通知连接测试", "Lumo · Test notification")
                            .into(),
                        text: locale
                            .text("通知渠道已连接。", "This channel is connected.")
                            .into(),
                        locale,
                    },
                )
            } else {
                (
                    serde_json::from_value(args["channelIds"].clone())
                        .map_err(|_| "接收渠道无效")?,
                    Notice {
                        title: name(args, "title", 300)?,
                        text: required(args, "text")?.into(),
                        locale,
                    },
                )
            };
            let key = format!(
                "gateway-notification-{}",
                host_store::fingerprint(&json!([
                    context.caller,
                    context.lineage.session_id,
                    tool,
                    args["commandId"]
                ]))
            );
            let results = state.public_deliver(&context.app, key, ids, notice).await?;
            Ok(json!({"items":results}))
        }
        _ => Err("未知通知操作".into()),
    }
}
