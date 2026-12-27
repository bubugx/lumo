import { remoteMessage } from "@lumo/i18n/remote-messages";
import { getLocale } from "./i18n";

// The desktop receives legacy display strings from native commands and paired devices.
// Look up only known application text at the display boundary so wire values, stored
// receipts, user-entered names, and unexpected diagnostics remain intact.
const messages: Readonly<Record<string, string>> = {
  快捷键设置来源无效: "Open the main Lumo window to change keyboard shortcuts.",
  快捷键录制来源无效: "Open the main Lumo window to record a shortcut.",
  快捷键命令无效: "This shortcut action is unavailable.",
  快捷键格式无效: "This shortcut format is invalid.",
  快捷键无效或重复: "Choose a valid shortcut that is not already assigned.",
  远程接入未开启或已关闭: "Remote connections are off. Turn them on to continue.",
  "Lumo 远程连接未开启或已关闭": "Remote connections are off. Turn them on to continue.",
  "Lumo 远程连接已经开启": "Remote connections are already on.",
  "请在 Lumo 主窗口管理远程接入": "Open the main Lumo window to manage remote connections.",
  远程接入已结束: "Remote access has ended.",
  配对设备索引无效: "The paired device list is invalid.",
  "配对信息无效，请重新配对": "The pairing information is invalid. Pair the device again.",
  "解除配对尚未完成，请联网重试": "Unpairing is incomplete. Check your connection and try again.",
  "配对邀请已过期，请重新生成连接码": "The invitation expired. Generate a new pairing code.",
  "连接暂时中断，正在自动重试…": "Connection interrupted. Reconnecting…",
  请先确认设备配对: "Confirm pairing on the other device first.",
  请在桌面端确认连接: "Confirm the connection on the computer.",
  请先在电脑上允许当前手机控屏: "Allow this phone to control the screen on the computer first.",
  "当前无法使用 Lumo 远程连接，可通过已授权的远程桌面操作。":
    "Lumo remote access is unavailable. You can still use authorized remote desktop control.",
  "电脑授权已失效，请重新连接": "This computer is no longer authorized. Reconnect to continue.",
  请在主窗口中打开移动端入口: "Open the mobile download page from the main Lumo window.",
  移动端平台无效: "This mobile platform is unsupported.",
  连接类型无效: "This connection type is invalid.",
  设备服务地址无效: "The device service address is invalid.",
  服务地址无效: "The service address is invalid.",
  服务地址格式不正确: "Enter a valid service address.",
  "服务地址需要 HTTPS": "Use an HTTPS address for the service.",
  "服务地址需要 HTTPS，本机开发可用 HTTP":
    "Use an HTTPS service address. HTTP is available for local development.",
  "设备连接需要 HTTPS 中继地址": "Use an HTTPS relay address for device connections.",
  设备连接标识无效: "The device connection ID is invalid.",
  "设备连接已存在或超过 20 台上限":
    "This connection already exists, or you have reached the limit of 20 devices.",
  连接设备中继超时: "The relay did not respond in time.",
  无法连接设备中继: "Could not connect to the relay.",
  连接已断开: "The connection closed.",
  设备连接已断开: "The device disconnected.",
  远程连接已断开: "The remote connection closed.",
  设备连接已取消: "The connection was canceled.",
  设备消息过大: "The device message is too large.",
  远程消息过大: "The remote message is too large.",
  "设备发送队列繁忙，请稍后核对原操作":
    "The device is busy. Check whether the action completed before retrying.",
  "远程发送队列繁忙，请稍后核对原操作":
    "The remote computer is busy. Check whether the action completed before retrying.",
  远程状态不可用: "Remote availability status is unavailable.",
  电源管理线程已停止: "The power manager stopped.",
  远程可用设置无效: "The remote availability settings are invalid.",
  "这台电脑尚未开启局域网唤醒桥，请先在电脑端设置":
    "Enable the wake bridge on this computer first.",
  缺少目标网卡地址: "Enter the remote network adapter’s MAC address.",
  远程可用操作不存在: "This remote availability action is unavailable.",
  应用目录不可用: "The Lumo data folder is unavailable.",
  应用目录不存在: "The Lumo data folder could not be found.",
  设备存储标识无效: "The saved device ID is invalid.",
  设备数据为空: "There is no device data to save.",
  设备存储操作无效: "This device storage action is invalid.",
  邀请有效期需为15至600秒: "The pairing invitation must expire within 15 to 600 seconds.",
  "获准电脑连接索引无效，请在设备管理中核对":
    "The authorized computer list is invalid. Check it in Devices.",
  获准电脑连接索引无效: "The authorized computer list is invalid.",
  此电脑已解除配对: "This computer has been unpaired.",
  "此电脑不在已授权连接中，请刷新":
    "This computer is no longer in the authorized list. Refresh the list.",
  "此电脑的配对已失效，请刷新设备列表": "This computer’s pairing expired. Refresh the device list.",
  "获准电脑凭据不可读取，请重新核对":
    "Could not read this computer’s authorization. Review the connection again.",
  "本机已暂停此连接；服务端尚未确认撤销，请联网后重试解除授权":
    "The connection is paused. The relay has not confirmed revocation. Reconnect to the internet and try again.",
  "手机授权连接已变化，请重新核对":
    "The phone’s authorization changed. Review the connection again.",
  "控屏设置无效，请重新选择电脑": "Screen control settings are invalid. Select the computer again.",
  "协助配对邀请已结束，请重新生成": "The assisted pairing invitation ended. Generate a new one.",
  此邀请不属于当前手机授权连接: "This invitation belongs to a different authorized phone.",
  "邀请已使用；如需断开已获准电脑，请在电脑设备管理中解除连接":
    "This invitation was used. To disconnect the authorized computer, remove it in Devices.",
  不支持的协助配对操作: "This assisted pairing action is unsupported.",
  "另一台手机正在协助配对，请稍后再试": "Another phone is helping with pairing. Try again shortly.",
  "获准电脑连接已达上限，请先解除不再使用的连接":
    "The authorized computer limit was reached. Remove an unused connection first.",
  "当前服务不支持限时协助配对，请更新服务后重试":
    "This relay does not support time-limited assisted pairing. Update it and try again.",
  "邀请已使用或过期，请重新核对": "The invitation was used or expired. Review the pairing again.",
  "申请身份已变化或已处理，请刷新并核对指纹":
    "The request changed or was already handled. Refresh and verify the fingerprint.",
  "手机授权或邀请有效期已变化，请重新核对":
    "Phone authorization or the invitation expiry changed. Review the pairing again.",
  获准连接索引异常: "The authorized connection list is invalid.",
  协作任务标识无效: "The collaboration task ID is invalid.",
  "未找到原任务，不能据此确认已停止":
    "The original task could not be found. Its stop status is unconfirmed.",
  协作会话不存在: "This collaboration chat no longer exists.",
  协作任务来源无效: "The collaboration task source is invalid.",
  "协作任务、项目或执行器无效": "The collaboration task, project, or agent is invalid.",
  "协作任务标识已用于其他任务，未重复派发":
    "This task ID is already in use. No duplicate task was sent.",
  无法创建协作会话: "Could not create the collaboration chat.",
  "协作会话未能保存，任务没有启动，请检查本机存储后重新安排。":
    "Could not save the collaboration chat. Check local storage before scheduling the task again.",
  通知标题或正文长度无效: "The notification title or message has an invalid length.",
  "通知配置损坏，请检查本地凭据":
    "The notification settings are damaged. Check the saved credentials.",
  通知配置序列化失败: "Could not save the notification settings.",
  "此渠道已启用接收端控制，请在客户端的通知设置中编辑":
    "This channel accepts chat commands. Edit it in Lumo’s notification settings.",
  请填写有效的渠道名称: "Enter a valid channel name.",
  渠道配置过长: "The channel configuration is too long.",
  "此机器人已在另一渠道启用任务控制，请编辑原渠道，避免接收连接冲突":
    "This bot already accepts task commands on another channel. Edit the existing channel to avoid a connection conflict.",
  "通知渠道最多 100 个": "You can save up to 100 notification channels.",
  包含出站通知未支持的配置字段:
    "The configuration has fields that outgoing notifications do not support.",
  通知渠道不存在: "This notification channel no longer exists.",
  请先启用该渠道: "Enable this channel before testing it.",
  "通知回执损坏，未自动重发": "The delivery receipt is damaged. Lumo did not retry automatically.",
  "上次发送被中断，结果未知；请核对接收端，未自动重发":
    "The previous delivery was interrupted. Check the recipient before retrying.",
  上次发送被中断: "The previous delivery was interrupted.",
  渠道已停用: "This channel is disabled.",
  "通知渠道已删除，请重新绑定": "This channel was deleted. Choose another notification channel.",
  "系统通知发送失败，请检查系统通知权限":
    "Could not send a system notification. Check your notification permissions.",
  通知标题不能为空: "Enter a notification title.",
  通知派发参数无效: "The notification delivery request is invalid.",
  "启动结果待核对；不会自动重发，请查看执行详情。":
    "The launch is unconfirmed. Check the run details. Lumo will not retry automatically.",
  "启动前已进入禁用时间，本次自动执行已跳过。":
    "The blocked time began before launch. This scheduled run was skipped.",
  "未启动，请查看执行详情与通知；本次触发不会自动重发。":
    "The task did not start. Check the run details and notifications. Lumo will not retry automatically.",
  "派发结果待核对，请查看执行详情；收到明确终态前禁止重发。":
    "Dispatch is unconfirmed. Check the run details and wait for a final status before retrying.",

  "请先保存 QQ 渠道": "Save the QQ channel first.",
  "请先关闭任务控制再识别接收对象，避免重复连接 QQ 网关":
    "Turn off task control before identifying the recipient to avoid a duplicate QQ connection.",
  "QQ 渠道已删除": "The QQ channel was deleted.",
  "渠道已修改，请重新识别接收对象": "The channel changed. Identify the recipient again.",
  通知地址格式无效: "Enter a valid notification URL.",
  "请填写 HTTPS 地址；本地服务可使用 HTTP，认证信息请填写在凭据字段":
    "Use an HTTPS URL, or HTTP for a local service. Enter authentication in the credential fields.",
  "请填写所选平台的机器人 Webhook 地址": "Enter the bot webhook URL for the selected platform.",
  "Telegram Bot Token 格式无效": "The Telegram bot token format is invalid.",
  "话题 ID 必须是正整数": "The topic ID must be a positive integer.",
  "QQ App ID 必须是数字": "The QQ App ID must contain only digits.",
  "请选择 QQ 接收对象类型": "Choose the QQ recipient type.",
  "OneBot 地址请勿包含查询参数，访问令牌请填写在独立字段中":
    "Remove the query parameters from the OneBot URL. Enter the access token in its own field.",
  "请填写 QQ 号或群号，并选择接收对象类型":
    "Enter a QQ user or group number and choose the recipient type.",
  "ntfy 地址须包含订阅主题": "The ntfy URL must include a topic.",
  不支持的通知平台: "This notification platform is unsupported.",
  通知网络初始化失败: "Could not initialize the notification connection.",
  "通知请求超时，接收结果未确认；请核对接收端":
    "The delivery timed out. Check the receiving account before retrying.",
  "通知网络请求失败，请检查网络、代理和通知地址":
    "The request failed. Check your network, proxy, and notification URL.",
  "读取通知响应失败，接收结果未确认":
    "Could not read the delivery response. Delivery is unconfirmed.",
  "通知响应过大，接收结果未确认": "The response was too large. Delivery is unconfirmed.",
  通知接口返回了无效文本: "The notification service returned invalid text.",
  "通知接口响应格式无效，未确认发送成功":
    "The notification service returned an invalid response. Delivery is unconfirmed.",
  平台未返回有效成功回执: "The platform did not confirm delivery.",
  通知服务未返回有效回执: "The notification service did not return a valid receipt.",
  "QQ 号或群号无效": "Enter a valid QQ user or group number.",
  通知平台不支持此请求: "The notification platform does not support this request.",
  "Slack 未返回 ok，请检查 Incoming Webhook":
    "Slack did not confirm delivery. Check the incoming webhook.",
  "OneBot 拒绝通知，请检查登录状态和接收对象":
    "OneBot rejected the message. Check the sign-in and recipient.",
  "ntfy 未返回发布回执": "ntfy did not confirm publication.",
  "QQ 未返回消息 ID，请检查机器人主动消息权限":
    "QQ did not return a message ID. Check the bot’s permission to send messages.",
  "QQ 获取 Access Token 失败，请检查 App ID / App Secret":
    "Could not retrieve the QQ access token. Check the App ID and App Secret.",
  "仅 QQ 官方机器人支持识别 OpenID": "Only official QQ bots support OpenID discovery.",
  "QQ 未返回网关地址，请检查机器人权限":
    "QQ did not return a gateway address. Check the bot’s permissions.",
  "QQ 网关地址无效": "The QQ gateway address is invalid.",
  "QQ 返回的网关地址无效": "QQ returned an invalid gateway address.",
  "连接 QQ 网关失败，请检查网络": "Could not connect to the QQ gateway. Check your network.",
  "QQ 心跳发送失败": "Could not keep the QQ connection alive.",
  "QQ 连接已关闭，请重试识别": "The QQ connection closed. Retry recipient discovery.",
  "QQ 网关读取失败": "Could not read from the QQ gateway.",
  "QQ 消息格式无效": "The QQ message format is invalid.",
  "QQ 网关认证失效或需要重连，请重试并检查机器人权限":
    "QQ authentication expired or the gateway disconnected. Check the bot’s permissions and try again.",
  "识别超时。请点击识别后向 QQ 机器人私聊发消息，或在群内 @机器人；沙箱模式需先添加测试成员":
    "Recipient discovery timed out. Try again, then message the QQ bot or mention it in the group. Add test members first in sandbox mode.",
  "微信登录返回了无效的 iLink 服务地址": "WeChat returned an invalid iLink service address.",
  "请先扫码连接微信，然后在微信 ClawBot 中发送一条消息以绑定通知接收对象":
    "Scan the QR code to connect WeChat, then send a message in WeChat ClawBot to link the recipient.",
  微信响应错误码格式无效: "WeChat returned an invalid error code.",
  "微信登录已失效，请在通知设置中重新扫码连接":
    "Your WeChat sign-in expired. Scan a new QR code in notification settings.",
  微信未返回有效发送回执: "WeChat did not confirm delivery.",
  微信未返回登录二维码: "WeChat did not return a sign-in QR code.",
  微信未返回二维码内容: "WeChat returned an empty QR code.",
  微信未返回机器人令牌: "WeChat did not return a bot token.",
  "微信未返回扫码用户 ID": "WeChat did not identify the user who scanned the code.",
  "微信未返回机器人 ID": "WeChat did not return a bot ID.",
  请先保存微信渠道: "Save the WeChat channel first.",
  "微信二维码已更新，请重新扫码": "The WeChat QR code changed. Scan the new code.",
  微信渠道已删除: "The WeChat channel was deleted.",
  微信扫码状态无效: "The WeChat sign-in status is invalid.",
  "微信二维码已更新，忽略旧登录结果":
    "A newer QR code replaced this WeChat sign-in. Scan the new code.",
  "微信连接已变更，请重新扫码": "The WeChat connection changed. Scan a new QR code.",
  "此微信机器人已绑定其他通知渠道，请编辑原渠道":
    "This WeChat bot is linked to another notification channel. Edit the existing channel.",
  "Agent 未安装": "The agent is not installed.",
  此渠道暂不支持接收任务: "This channel does not support incoming tasks.",
  此渠道不支持接收任务: "This channel does not support incoming tasks.",
  "请选择任务控制使用的 Agent 和工作区": "Choose an agent and workspace for task control.",
  任务权限模式无效: "The task permission mode is invalid.",
  "请填写允许派发任务的用户 ID": "Enter the user IDs allowed to send tasks.",
  "QQ 任务控制支持私聊或群聊，请选择对应对象":
    "Choose a private chat or group chat to receive QQ task commands.",
  "Telegram 接收任务请填写数字 Chat ID": "Enter a numeric Telegram chat ID to receive tasks.",
  正在连接任务机器人: "Connecting to the task bot…",
  "已连接，等待授权用户发送任务": "Waiting for an authorized user to send a task.",
  "已连接，仅接收扫码用户的任务": "Accepting tasks from the user who scanned the QR code.",
  机器人返回了无效的长连接地址: "The bot returned an invalid connection URL.",
  机器人消息格式无效: "The bot returned an invalid message.",
  机器人连接已关闭: "The bot connection closed.",
  "OneBot WebSocket 地址无效": "Enter a valid OneBot WebSocket URL.",
  "请填写 OneBot 正向 WebSocket 地址，令牌填写在访问令牌字段":
    "Enter the OneBot forward WebSocket URL. Enter its token in the access token field.",
  "Telegram 接收失败，请检查 Token 和轮询冲突":
    "Could not receive Telegram messages. Check the token and look for another client polling the bot.",
  "Telegram 接收格式无效": "Telegram returned an invalid update format.",
  "OneBot 连接关闭": "The OneBot connection closed.",
  "Slack 未返回连接地址": "Slack did not return a connection URL.",
  "Slack 心跳超时": "The Slack connection timed out.",
  "Slack 心跳失败": "Could not keep the Slack connection alive.",
  "Slack 连接关闭": "The Slack connection closed.",
  "Slack 接收失败": "Could not receive Slack messages.",
  "Slack 请求重连": "Slack requested a new connection.",
  "钉钉未返回 Stream 地址": "DingTalk did not return a Stream URL.",
  "钉钉未返回 Stream ticket": "DingTalk did not return a Stream ticket.",
  钉钉心跳超时: "The DingTalk connection timed out.",
  钉钉心跳失败: "Could not keep the DingTalk connection alive.",
  钉钉连接关闭: "The DingTalk connection closed.",
  钉钉接收失败: "Could not receive DingTalk messages.",
  钉钉请求重连: "DingTalk requested a new connection.",
  钉钉回调格式无效: "DingTalk returned an invalid callback.",
  "QQ 未返回网关": "QQ did not return a gateway address.",
  "QQ 心跳超时": "The QQ connection timed out.",
  "QQ 连接关闭": "The QQ connection closed.",
  "QQ 接收失败": "Could not receive QQ messages.",
  "QQ 请求重新认证，请检查机器人权限":
    "QQ requested authentication again. Check the bot’s permissions.",
  企微心跳超时: "The WeCom connection timed out.",
  企微连接关闭: "The WeCom connection closed.",
  企微接收失败: "Could not receive WeCom messages.",
  "企微机器人被其他连接接管，请停用重复连接":
    "Another connection took over the WeCom bot. Disable the duplicate connection.",
  飞书消息分片无效: "Feishu returned an invalid message fragment.",
  飞书消息分片不一致: "The Feishu message fragments did not match.",
  飞书消息过长: "The Feishu message is too long.",
  无法识别飞书应用机器人身份: "Could not identify the Feishu bot.",
  飞书未返回连接地址: "Feishu did not return a connection URL.",
  "飞书连接缺少 service_id": "The Feishu connection is missing its service ID.",
  飞书心跳超时: "The Feishu connection timed out.",
  飞书连接关闭: "The Feishu connection closed.",
  飞书接收失败: "Could not receive Feishu messages.",
  飞书事件格式无效: "Feishu returned an invalid event.",
  "QQ API 地址无效": "The QQ API URL is invalid.",
  "QQ 网关认证发送失败": "Could not send authentication to the QQ gateway.",
  "微信 API 地址无效": "The WeChat API URL is invalid.",
  微信接口地址无效: "The WeChat endpoint URL is invalid.",
  微信网络初始化失败: "Could not initialize the WeChat connection.",
  机器人接口地址无效: "The bot endpoint URL is invalid.",
  机器人长连接地址无效: "The bot connection URL is invalid.",
  长连接请求无效: "The connection request is invalid.",
  机器人长连接超时: "The bot connection timed out.",
  "机器人长连接失败，请检查网络、凭据和应用权限":
    "Could not connect to the bot. Check your network, credentials, and app permissions.",
  机器人连接发送失败: "Could not send a message to the bot.",
  "Telegram 地址无效": "The Telegram URL is invalid.",
  "Telegram 网络初始化失败": "Could not initialize the Telegram connection.",
  "OneBot 连接请求无效": "The OneBot connection request is invalid.",
  "OneBot 令牌无效": "The OneBot token is invalid.",
  "OneBot 心跳超时": "The OneBot connection timed out.",
  "OneBot 接收失败": "Could not receive OneBot messages.",
  "OneBot 连接断开": "The OneBot connection closed.",
  "钉钉 Stream 地址无效": "The DingTalk Stream URL is invalid.",
  飞书连接地址无效: "The Feishu connection URL is invalid.",
  飞书心跳失败: "Could not keep the Feishu connection alive.",
  飞书帧格式无效: "Feishu returned an invalid frame.",
  飞书事件确认失败: "Could not acknowledge the Feishu event.",
  无法创建任务收件箱: "Could not create the task inbox.",
  收件箱权限设置失败: "Could not set task inbox permissions.",
  任务收件箱打开失败: "Could not open the task inbox.",
  任务收件箱忙: "The task inbox is busy.",
  任务收件箱初始化失败: "Could not set up the task inbox.",
  "待处理任务过多，请先处理本机收件箱":
    "Too many tasks are pending. Process some tasks in the local inbox first.",
  任务收件箱不可用: "The task inbox is unavailable.",
  凭据标识无效: "The credential ID is invalid.",
  凭据路径不能是符号链接: "The credential path must not be a symbolic link.",
  凭据文件无效: "The credential file is invalid.",
  "凭据内容无效，请重新保存配置":
    "The saved credentials are invalid. Save the configuration again.",
  "凭据内容超过 1 MiB": "The credential data exceeds 1 MiB.",
  凭据目录无效: "The credential directory is invalid.",
};

const fields: Readonly<Record<string, string>> = {
  webhookUrl: "webhook URL",
  token: "access token",
  chatId: "chat ID",
  appId: "App ID",
  appSecret: "App Secret",
  targetId: "recipient ID",
  endpoint: "endpoint URL",
  botToken: "bot token",
  appToken: "app token",
  botSecret: "bot secret",
  receiveUrl: "WebSocket URL",
  scope: "task scope",
};

const diagnostics: readonly [string, string][] = [
  [
    "Lumo 远程连接已暂停，关闭设置保存失败，请重试：",
    "Remote access is paused, but the change could not be saved. Try again. Details: ",
  ],
  ["已停止本次连接，解除配对未完成：", "Disconnected, but unpairing is incomplete. Details: "],
];

export function settingsMessage(message: string | undefined): string {
  const locale = getLocale();
  if (locale === "zh-CN" || !message) return message ?? "";
  const key = message.replace(/^(?:RemoteConnectionError|Error):\s*/, "");
  if (Object.hasOwn(messages, key)) return messages[key];
  for (const [prefix, english] of diagnostics) {
    if (key.startsWith(prefix)) return english + settingsMessage(key.slice(prefix.length));
  }
  const missing = /^(请填写 |任务控制缺少 )([a-zA-Z][a-zA-Z0-9]*)$/.exec(key);
  if (missing) {
    const field = Object.hasOwn(fields, missing[2]) ? fields[missing[2]] : missing[2];
    return missing[1] === "任务控制缺少 "
      ? `Enter the ${field} to use task control.`
      : `Enter the ${field}.`;
  }
  const status = /^通知接口返回 HTTP (\d{3})，请检查凭据、机器人权限或限流状态$/.exec(key);
  if (status)
    return `The notification service returned HTTP ${status[1]}. Check credentials, bot permissions, and rate limits.`;
  const denied = /^(平台|Telegram|微信)拒绝通知（错误码 (-?\d+)）(?:，请[^\n]+)?$/.exec(key);
  if (denied) {
    const code = denied[2];
    if (denied[1] === "Telegram")
      return `Telegram rejected delivery (code ${code}). Check the token, chat ID, and bot permissions.`;
    if (denied[1] === "微信")
      return `WeChat rejected delivery (code ${code}). Send a message in ClawBot or scan the QR code again.`;
    return `The platform rejected delivery (code ${code}). Check credentials, bot settings, the recipient, and sending limits.`;
  }
  return remoteMessage(locale, message);
}
