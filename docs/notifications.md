# 客户端消息通知

Lumo 桌面客户端支持复用通知渠道，将定时任务的执行结果推送到个人微信、飞书、企业微信、钉钉、Slack、Telegram、QQ、ntfy 和自定义 Webhook。

已启用并声明 `notifications.send` 权限的插件可在 Lumo 运行期间发送带插件名称的本机系统通知。插件提供标题和正文，由 Agent 按需启动的后台工具须在有写入授权的调用中发送。系统通知权限和专注模式会影响横幅展示。调用方式可在「工具配置 → 插件 → 开发文档」中查看。[插件开发指南](plugin-api.md)

## 配置和使用

1. 打开 **设置 → 消息通知 → 添加通知渠道**，选择平台、填写名称和连接信息。
2. 保存后点击渠道的 **测试**，在接收端确认消息到达。测试系统通知可检查本机通知中心；系统权限和专注模式会影响是否展示横幅。
3. 在 **定时任务 → 新建 / 编辑 → 接收通知** 中选择一个或多个渠道，保存任务。
4. 完成、失败、停止或确认未启动时，任务发送通知。消息包含该轮最终答复摘要和交付文件名；完整结果及文件仍在 Lumo 的执行详情中查看。

没有选择接收渠道时，默认使用系统通知。任意外部渠道发送失败或结果未知时，客户端记录各渠道回执，并补充系统通知。任务执行状态与通知发送状态相互独立：通知失败不会把已完成的任务改为执行失败。

任务卡片显示绑定数量；**执行详情 → 消息通知** 显示发送状态、平台错误码和系统回退结果。渠道停用或删除后，既有计划保留原绑定以提示修复，不会悄悄将任务绑定到其他账号；可以取消原选择或点击“恢复系统通知”。

## 平台接入方式

| 平台 | 接入方式 | 必需配置与说明 |
| --- | --- | --- |
| 微信 | ClawBot / iLink 扫码连接 | 先填写渠道名称，点击“微信扫码连接”，手机扫码确认；随后在微信 ClawBot 中发送一条私聊消息，完成接收绑定。无需企业微信、公众号或公网回调。 |
| 飞书 / Lark | 群自定义机器人 Webhook | 填写 Webhook；启用签名校验时填写签名密钥。关键词安全策略须让任务名称或消息包含对应关键词。 |
| 企业微信 | 群机器人 Webhook | 填写企业微信群机器人的 Webhook。此渠道与个人微信独立。 |
| 钉钉 | 群自定义机器人 Webhook | 填写 Webhook；启用加签时填写 `SEC…` 密钥。支持自动生成时间戳和 HMAC 签名。 |
| Slack | Incoming Webhook | 在 Slack 应用中启用 Incoming Webhooks，选择接收频道并复制 URL。 |
| Telegram | Bot API | 从 BotFather 获取 Bot Token，填写 Chat ID。先向机器人发送 `/start`，群聊需添加机器人并授予发送权限；可选填论坛话题 ID。 |
| QQ 官方机器人 | App ID / App Secret + QQ Bot API | 在 QQ 开放平台创建机器人，填写凭据后保存。点击“识别接收对象”，60 秒内私聊机器人或在目标群中 @机器人；也可手动填写 OpenID / 频道 ID。OpenID 不是 QQ 号。支持沙箱。 |
| QQ · OneBot | OneBot v11 HTTP API | 填写 OneBot 服务根地址，可选访问令牌，以及接收 QQ 号或群号。适用于已有 NapCat 等服务的用户。 |
| ntfy | 主题发布 API | 填写 `https://ntfy.sh/主题` 或自建服务的完整主题地址；手机订阅同一主题，可选 Bearer 令牌。 |
| 自定义 Webhook | JSON POST | 填写接收地址，可选 Bearer 令牌。HTTP 2xx 表示服务已接收。 |

自定义 Webhook 的消息结构：

```json
{
  "title": "Lumo · 每日日报 · 已完成",
  "text": "该轮任务的最终结果摘要",
  "source": "lumo",
  "kind": "schedule"
}
```

微信接入参考 nexu 的 `openclaw-weixin` iLink 协议。扫码用户的私聊是通知接收对象；未开启“聊天任务控制”时，客户端只读取消息以更新会话凭据；开启后，来自扫码用户的新文字可提交给绑定的 Agent，并回传任务结果。微信会话或登录失效时，通知显示失败并回退系统通知，需要在 ClawBot 发消息刷新会话或重新扫码。

QQ 官方机器人的主动消息受平台的机器人权限、审核状态、接收关系和发送额度约束。识别 OpenID 成功并不等于已获无限主动推送权限；请用“测试”确认当前接收对象可用。OneBot 需要用户已有的机器人 HTTP 服务，Lumo 不负责安装或登录第三方 QQ 客户端。

## 从聊天客户端派发任务

打开 **设置 → 消息通知 → 编辑渠道 → 聊天任务控制**，开启“允许从此客户端派发任务”，选择已安装的 Agent、执行工作区和权限。默认权限为“每次询问”，需要权限时会向聊天发送提示，并在 Lumo 中确认。其他平台还需要填写接收会话 ID 与授权用户 ID；微信只允许二维码绑定用户的私聊。

通知 Webhook 用于定时任务推送。接收聊天任务需要应用机器人的连接配置：飞书、企微、钉钉和 Slack 的通知 Webhook 自身不能接收指令，需要额外创建并配置下表中的应用机器人。可以将通知和应用机器人都加入同一群。

| 平台 | 接收任务的方式 | 配置重点 |
| --- | --- | --- |
| 微信 | 复用 ClawBot / iLink 轮询 | 扫码连接后选择 Agent / 工作区，只接受扫码用户的私聊；无须公网回调。 |
| 飞书 / Lark | 企业自建应用长连接 | App ID / App Secret；订阅 `im.message.receive_v1`，授予接收及发送消息权限并发布应用；会话使用 `chat_id`，用户使用 `open_id`，群聊需要 @当前应用机器人。国际版勾选 Lark。 |
| 企业微信 | 智能机器人 API 模式长连接 | Bot ID / Secret；私聊会话填 `userid`，群聊填 `chatid`，授权用户填 `userid`。与群通知 Webhook 分别配置。 |
| 钉钉 | 企业应用机器人 Stream | Client ID / Client Secret，启用 Stream 和机器人消息回调；会话填 `conversationId`，用户填 `senderStaffId`（缺失时使用 `senderId`）；群聊需要 @机器人。 |
| Slack | Socket Mode | `xapp` App Token（`connections:write`）和 `xoxb` Bot Token（`chat:write`）；订阅 `message.im` 与 `app_mention`；会话填频道 ID / 私聊频道 ID，授权用户填成员 ID；将机器人加入频道，群聊需要 @机器人。 |
| Telegram | Bot API 长轮询 | 沿用 Bot Token、数字 Chat ID 和可选话题 ID；授权用户使用数字 User ID；不能与其他轮询进程或 Webhook 共用同一 Bot。Lumo 不会自动删除已有 Webhook。 |
| QQ 官方机器人 | 官方机器人网关 | 沿用 App ID / App Secret、接收对象及沙箱设置；先识别接收对象，再开启任务控制。授权用户私聊填 `user_openid`，群聊填 `member_openid`，群聊通过 @机器人触发。任务控制目前支持私聊、群聊。 |
| QQ · OneBot | OneBot v11 正向 WebSocket | 额外填写 `ws://` / `wss://` 地址，访问令牌与 HTTP 一致，消息格式选择数组；授权用户填 QQ 号，群聊需要 @当前机器人。 |

ntfy 和自定义 Webhook 继续用于通知。

普通文字会创建独立的 Lumo 任务会话，接收回执中包含任务 ID。也可以使用：

| 指令 | 行为 |
| --- | --- |
| `/task 帮我检查项目中的构建错误` | 创建独立任务，与直接发送文字相同。 |
| `/status [任务ID]` | 查看任务状态；省略 ID 时查询当前聊天中自己最近派发的任务。 |
| `/result [任务ID]` | 获取该任务的结果摘要和交付文件名。 |
| `/stop [任务ID]` | 停止任务；持续目标 / 循环任务会先暂停后停止。 |
| `/reply 任务ID 请再补充测试覆盖率` | 在已结束的原任务会话中继续；执行中的任务需先等待或停止。 |
| `/help` 或 `/start` | 查看指令说明。 |

`/goal` 和 `/loop` 也可作为任务内容传入现有执行器。目标任务等待整个目标完成 / 暂停 / 阻塞后再回传，不将中间轮次当成最终结果。任务 ID 可使用至少 6 个字符且没有歧义的前缀。Telegram 群聊支持 `/task@机器人用户名 内容`。

客户端会自动发送接收回执、权限等待提示和终态结果；权限提示每轮最多一次。长结果按平台限制截断，完整结果及文件保留在 Lumo。钉钉会话回复地址、微信上下文、QQ 被动回复都有平台时效限制，过期后可发送新的 `/result` 重新查询。回复失败会保留回执，并通过系统通知提示。

每个指令只能访问**相同渠道、相同聊天、相同发送者**创建的任务，群成员之间不能查询或停止对方任务。`/reply` 要求原任务的 Agent、工作区和权限仍与当前渠道一致，配置改变后请创建新任务。最多同时执行 3 个聊天任务，其他任务保留在收件箱中；状态查询和停止指令优先处理。

接收连接只在桌面客户端运行且电脑唤醒时工作。消息先写入本地 SQLite 收件箱，再确认平台事件或推进轮询游标；平台重推会按渠道和消息 ID 去重。任务领取与会话保存先于 Agent 执行。客户端重启后，启动状态不明的任务不会自动重跑。已完成的结果保存独立快照，后续本机聊天不会改写已回传的内容。

关闭任务控制、撤销用户授权，或变更 Agent / 工作区 / 会话 / 凭据会使尚未启动的旧消息失效；关闭接收不会自动停止已经执行的任务，可在 Lumo 中停止。原始回复路由、钉钉会话 Webhook 和平台游标只保留在本机，不进入工作区快照或远程设备投影。同一个机器人只能在一个渠道开启任务接收，避免多个轮询或网关连接冲突。

## 执行与持久化

- 定时任务仍由运行中的桌面客户端调度。退出或休眠期间不会在云端触发；恢复后的补跑语义沿用现有定时任务机制。
- 每次运行创建时保存当时的渠道 ID 快照。编辑计划的绑定只影响后续运行。发送时使用渠道当前保存的连接信息和启用状态。
- 旧执行记录不会补发通知。新运行只有在确定结束或确认未启动时才发送；派发结果未知时继续核对，避免把不确定的执行当作已结束。
- Webhook、密钥、Bot Token、微信登录令牌、会话令牌和同步游标使用本机现有凭据存储，位于应用数据目录的 `credentials/`。macOS / Linux 使用目录 `0700`、文件 `0600`；沿用应用的本地文件存储方式，不声称是系统钥匙串或加密存储。
- 设置列表只返回已脱敏配置和“哪些凭据已保存”的标记。编辑时留空保留凭据，可明确清除可选签名或令牌。工作区快照和设备同步不包含渠道凭据。
- 原生层在网络发送前持久化接收渠道的回执占位，再写入发送结果。相同运行 ID / 渠道 ID 的重复调用读取回执，避免在刷新或恢复时重复推送。
- 如果在网络请求期间崩溃，恢复后显示“结果待核对”，不自动重发。HTTP 超时也可能发生接收端已收到、客户端尚未收到确认的情况，因此不进行自动网络重试。这不提供跨进程或跨设备的严格一次送达保证。
- “已提交发送”表示平台返回成功回执，或操作系统通知接口已接受提交；不代表接收人已读，也不保证系统显示横幅。平台限制会对长文本进行保留 Unicode 边界的截断，完整结果保留在客户端。

## 实现和验证入口

- React 设置、表单和运行详情：`NotificationSettings.tsx`、`ScheduleNotificationPicker.tsx`、`ScheduleRunDetails.tsx`。
- 调度及运行通知意图：`lib/schedules.ts`、`lib/schedule-notifications.ts`。
- Rust 凭据、回执和系统通知：`src-tauri/src/notifications.rs`。
- 双向任务：`lib/channel-tasks.ts`、`ChannelControlSettings.tsx`、`src-tauri/src/notifications/control.rs` 与 `notifications/control/`。
- 原生双向验收：`node scripts/verify-channel-tasks-native.mjs`，真实 OneBot WebSocket → 原生持久化收件箱 → 生产任务运行器 → 原生 HTTP 回复，Agent 答复使用隔离夹具。
- 平台适配与微信扫码、消息上下文更新：`src-tauri/src/notifications/providers.rs`、`src-tauri/src/notifications/wechat.rs`。
- 浏览器流程验证：`node scripts/verify-notification-channels-ui.mjs`。
- 隔离原生链路验证：`node scripts/verify-notification-channels-native.mjs`，使用单独应用 identifier、本地 HTTP 接收器和模拟 Agent 答复，不访问用户真实工作区或平台账号。

参考：[dsh-push-notify](https://github.com/ztllll/dsh-push-notify)、[agent-notify](https://github.com/hellolib/agent-notify)、[QQ 机器人接入说明](https://nexu.io/zh/blog/how-to-connect-qq-ai-bot)、[nexu](https://github.com/nexu-io/nexu)。本实现按各平台协议编写原生适配器，不要求用户安装这些参考项目。
