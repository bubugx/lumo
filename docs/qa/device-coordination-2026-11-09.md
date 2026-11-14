# 设备协作验收

本批新增桌面控制端与手机端的多电脑派发/观察/汇总，复用原有端到端加密配对。最终发布仍等待整体跨平台验收；以下不等同于多台物理电脑或真实 Agent 执行验收。

## 已取得的证据

- `scripts/verify-multi-device.mjs`：真实本地中继、两个独立配对、并行连接、同名会话隔离、切换中的旧回包拒绝、重命名/移除/重启恢复、旧单配对迁移通过。
- `scripts/verify-mobile-persistence.mjs`：手机连接器的原生安全存储边界适配、掉线重连、后台恢复、解除配对通过。
- `scripts/verify-device-coordination.mjs`：生产桌面管理组件和移动端导出，真实本地加密中继，两个独立生产桌面 store/dispatchRemote。通过界面添加设备、选择项目/执行器、并行派发；模拟已接收但丢失确认回包，核对后没有重复启动；实际审批消息经定向通道处理；单设备失败不影响另一设备，完整结果超过快照截取长度，自动汇总仅执行一次；手机重载恢复记录且不重发，可打开准确的设备会话；重命名、移除和窄屏深色布局通过。
- `--native`：实际启动 macOS Tauri/WebKit 客户端，以原生多 socket 和私有凭据连接两个独立目标，验证命名空间拒绝、并行派发、完整结果、自动汇总与持久化。结果见 `work/deploy/device-coordination-native-result.json`。
- `device-coordination.test.ts`：存储先于派发、并行任务状态、失败汇总、重启后不确定派发核对、存储失败重试、坏记录保护、汇总持久化失败、新快照到达期间的观察、结果截取和旧协议拒绝。
- `device-storage.test.ts`：大中文/Emoji 数据跨分片还原，失败写入/清单提交保留旧代，旧分片提交后清理，缺失或越界索引明确拒绝。
- `remote-operations.test.ts`：目标关联幂等、冲突拒绝、保存完成前不运行、不切换本机页面、保存失败可见、分页读取实际助手文本、禁止用任意会话 ID 读取结果。

## 证据范围

目标端执行器和目标端原生持久化在双目标协议联调里使用隔离适配，避免调用真实项目或消耗真实账号额度。原生验收验证的是控制端 WebKit、Rust 连接及私有存储，不能据此声称目标电脑的 Windows 客户端或两台物理电脑的真实 Agent 同时执行已验收。Windows 完整运行、Linux 最新回归及最终打包发布仍保留为整体待办。

本轮实际原生复验通过（2026-11-09 14:01 UTC）。首次分片存储测试在 UI 完成时立即读取，早于异步持久化完成；验收改为等待生产 coordinator.sync() 后检查，不改变业务实现或缩小断言。桌面全量 Vitest 为 37 文件 / 223 项通过；桌面和移动端类型检查及移动 Web 导出通过。

产品设置页已实际验证“外部访问”无入口、“设备与协作”可打开。旧 MCP 管理界面已移至 scripts/fixtures 开发者协议验收夹具，不再属于产品源码或正式导航。后端协议能力保留；既有配对与多设备协作不受此界面清理影响。

续验：macOS 原生恢复协调器、移出正式源码后的开发协议夹具均重新通过；设置页浏览器验收于 15:03 UTC 复验通过。官网使用指南不再向普通用户介绍旧开发者外部接口，官网构建、工作区类型检查和完整 JS 测试通过（桌面 225、AgentPlay 查看器 361、服务端 24 及 1 项环境跳过）。

Linux Ubuntu ARM64 的实际 Tauri/WebKit 控制端现也通过双目标并行派发、完整结果读取、单次自动汇总、原生多 socket、命名空间拒绝和私有分片持久化。报告 `work/deploy/linux-device-coordination-native-result.json`，日志 `work/qa-vms/linux-device-controller-native-loopback.log`。两个执行目标仍使用独立的生产 store/dispatchRemote 与受控 Agent 执行器，不是两台物理电脑或真实订阅模型测试。首次 Linux 运行因验收进程继承下载代理、WebKit 将回环 HTTP 回调发往代理而超时；原日志保留 `work/qa-vms/linux-device-controller-native-before-loopback.log`。仅在验收子进程追加回环 NO_PROXY 后通过，产品 CSP 未扩大。
