# 远程可用与移动端紧凑页面验收

日期：2026-11-19。对应需求：电脑不合盖，熄屏/锁屏后手机仍可发起工作；关闭桌面窗口后继续运行；按条件支持睡眠唤醒与登录恢复。后续增加了两轮移动端密度、对齐及选择框细节调整。

## 已实现的使用路径

1. 在桌面端「设置 → 设备与协作 → 手机连接」开启「接电时保持远程可用」。任务运行保护默认开启；登录恢复、唤醒桥需在电脑上主动设置。
2. 手机「连接管理」显示实际后台保护状态，可切换接电保护。离线时保留上次在线配置并明确标注，不把缓存状态当实时状态。
3. 手机「后台任务」选择已有项目和 Agent，提交文本任务。原生宿主解密、验证已信任配对、原子保存任务及去重回执，复用现有执行队列启动 CLI。手机可查看结果、停止任务、允许/拒绝具体操作以及回答问题。
4. 桌面主窗口关闭后仍运行。退出整个应用会停止连接；开启登录恢复后，在用户登录时启动应用。未实现注销后继续工作的系统服务，也不会绕过 FileVault、BitLocker 或系统登录。
5. 可配置目标电脑的 MAC/私有 IPv4 广播地址。目标离线时，手机通过另一台已配对且开启唤醒桥的在线 Lumo 电脑发送 WOL。发包后等待目标真正上线，90 秒超时明确失败；不会把「包已发送」显示为「已唤醒」。当前未提供路由器/NAS 的独立桥接程序。

## 移动端最终调整

- 状态标题和添加设备并排，设备名称、连接状态及管理入口放在同一行。
- 卡片内边距 12，主要卡片间隔 10；说明左对齐，去掉旧通用正文样式自带的居中和底部留白。
- 运行说明按需展开；任务保护和登录恢复同排显示。
- 项目和 Agent 并排选择，标签移至框外；统一 40 高度、10 水平内边距、13 号值文本、图标垂直居中。展开时明确显示选中状态。长名称单行省略，选择列表可查看完整名称。
- 任务输入框最小高度 76，最大 160；占位文字使用辅助色。提交入口与授权提示同排。
- 任务标题与状态横排，审批命令和问题左对齐，允许/拒绝并排；长结果可展开，超过传输限额的结果明确提示到电脑会话查看。
- 下拉展开状态已实际点击验收；另将展示文本替换为长项目名称做布局压力检查，40 高度、箭头位置和横向边界保持正确。
- 375×667 首屏可以看到任务输入与提交入口；430×932、852×393 也检查了横向溢出和实际操作。

## 实际验证结果

| 能力 | 环境与验证方式 | 结果 |
| --- | --- | --- |
| macOS 防睡眠 | M1 Pro / macOS 14.4.1，IOKit 真实请求，`pmset -g assertions` | 已确认存在 Lumo assertion，关闭设置后释放 |
| 真实熄屏后发起任务 | `pmset displaysleepnow`；CoreGraphics `CGDisplayIsAsleep` 确认屏幕关闭后提交；完成时再次确认屏幕仍关闭；最后恢复亮屏 | 通过 |
| 超过 WebView 后台节流时间 | 主窗口关闭并导航到 `about:blank`，等待 360000 ms 后提交新任务 | 通过，不依赖任何应用页面 JS |
| 原生任务与真实模型 | 真实生产中继、生产 DeviceChannel、AES-GCM、真实安装的 Codex CLI 与模型 | 返回 `LUMO_REMOTE_NATIVE_OK` |
| 请求去重 | 同一请求提交两次，统计真实子进程启动；更改内容复用 ID 被拒绝 | 执行一次 |
| 连接恢复 | 真实 WebSocket 断开重连；杀死隔离应用进程并重新启动 | 配对和完成回执自动恢复 |
| 停止、审批、问答 | 独立协议验收子进程；实际手机页面操作 | 停止成功，允许/拒绝及回答真实送达子进程 |
| Windows 原生 | Windows ARM64 虚拟机，OS build 26300；实际 Tauri/WebView2 程序 | 后台连接、子进程任务、审批拒绝、进程重启恢复通过 |
| Windows 电源请求 | 实际调用 `SetThreadExecutionState`，再查询 `powercfg /requests` | 检测到 SYSTEM 请求，关闭后释放 |
| 登录项 | macOS plist 写入与 `plutil`；Windows HKCU Run 写入；实际设置组件开关启用/撤销 | 通过；没有注销/重启操作系统验收 |
| WOL 发包 | 真实 UDP 端口 9 接收器；检查 102 字节与目标 MAC；拒绝公网地址 | 发包链路通过，未证明物理硬件睡眠唤醒 |
| 手机页面 | 生产 Expo Web 导出 + Playwright + 实际原生宿主和中继；不是模拟任务 API | 提交、审批、开关、离线刷新、重连与历史均通过，无页面 JS 异常 |

Windows VM 的时钟曾慢约 3.7 小时，导致加密消息的 120 秒时效验证拒绝握手。校正**验收虚拟机**时钟后测试通过，没有放宽产品的消息时效校验。

## 回归与验证范围

- 桌面、移动端 TypeScript 检查通过；移动端生产导出成功。
- 远程连接、信任、操作、设备注册表与队列 5 个 Vitest 文件、30 项用例通过。
- Rust 原生相关 7 项测试通过，覆盖电源策略、WOL 地址/包格式、加密房间与篡改校验、持久化幂等和房间隔离、任务路径、输出体积与审批信息。
- 原生契约生成检查、生产依赖架构检查通过，零循环和违规。
- Android 存储适配器验收通过：安全存储、全新实例恢复、后台/前台重连、解除配对。此项不是 Android 物理手机测试。
- 尝试执行原有 `verify-mobile-features.mjs`：前四组连接、导航与输入框检查通过，之后卡在旧按钮「切换为群聊」。当前工作区已有另一项「角色模式」修改，旧脚本仍查找旧按钮及手动成员选择。未宣称该跨功能脚本全通过，也没有回退其他工作的角色模式改动。

## 明确边界

- **本次真正清除 WebView 仍可用的是新「后台任务」路径**。它支持已有项目、已有 Agent 和文本任务；原有复杂会话、附件、角色协作等没有全部迁移到原生请求分发。macOS 主 WebView 同时禁用了受支持版本的后台节流，但这不是 Windows 保证。
- 实际熄屏已经验证；**没有实际触发 macOS/Windows 锁屏**，所以锁屏下的钥匙串、额外账户认证、UAC/安全桌面与 GUI 自动化行为不能算通过。系统保持运行时普通原生 CLI 可工作，不等于所有桌面交互都可工作。
- Windows 验证使用实际 Windows 虚拟机，不是实体笔记本。物理网卡、Modern Standby、电池、合盖、主动睡眠和厂商电源策略仍需在目标机器验收。
- 没有第二台可控的支持 WOL 的睡眠实体电脑，因此只验证了发包、目标限制和手机等待上线逻辑。不能承诺所有 Mac/Windows 设备都能唤醒。
- 登录项创建与进程重启恢复已验证；系统重启、注销、磁盘解锁及登录触发没有实际执行。**注销前不登录仍工作**需要独立服务身份和凭证方案，本次未实现。
- 原生运行中被杀死的任务遵守现有队列恢复策略，可能标记为中断/暂停；不自动重放可能具有副作用的任务。已完成任务历史可以恢复。
- 本次构建和运行的是隔离 QA 应用与本地生产 Web 导出，没有发布更新或替换已安装的正式客户端。

## 复现与证据

```sh
# macOS 原生应用 + 真实模型 + 手机生产页面
LUMO_REMOTE_REAL_AGENT=1 LUMO_REMOTE_MOBILE_UI=1 node scripts/verify-remote-availability-native.mjs

# 增加真实熄屏与六分钟空闲。会短暂关闭显示器，再自动恢复。
LUMO_REMOTE_DISPLAY_SLEEP=1 LUMO_REMOTE_IDLE_MS=360000 LUMO_REMOTE_REAL_AGENT=1 LUMO_REMOTE_MOBILE_UI=1 node scripts/verify-remote-availability-native.mjs

# 已配置的隔离 Windows ARM64 验收 VM
node scripts/verify-remote-availability-windows.mjs
```

脚本使用独立应用标识和数据目录，验收结束关闭测试进程并删除测试登录项。`--skip-build` 仅用于源代码与已构建隔离二进制一致的复查。Windows 脚本利用本机已有 Microsoft SDK 交叉编译，通过 SSH 反向转发连接本地中继；系统时钟偏差过大时校正测试 VM 的时钟。

- 当前 macOS 与手机完整验收 19 项通过：`work/deploy/remote-availability-native/result.json`
- 真实熄屏与六分钟空闲验收 20 项通过：`work/deploy/remote-availability-native/result-idle.json`
- 显示器状态证据：`work/deploy/remote-availability-native/display-power.txt`
- Windows 验收 8 项通过：`work/deploy/remote-availability-windows/result.json`
- Windows 电源请求：`work/deploy/remote-availability-windows/power-requests.txt`
- 紧凑首屏、审批及离线截图：`work/deploy/remote-availability-native/mobile-compact-overview.png`、`mobile-approval.png`、`mobile-offline.png`

最终任务表单细节截图：`work/deploy/remote-availability-native/mobile-task-form.png`。长名称、选择面板截图：`mobile-selector-long-name.png`、`mobile-selector-open.png`。
