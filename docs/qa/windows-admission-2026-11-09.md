# Windows 活动登记与原生上下文隔离

本批把任务登记、历史执行区间核验和原生上下文接纳提取为共用内部策略，接入此前已实现的 Windows 范围锁与受保护账本。Windows 的公开活动接纳和联合恢复仍未开启；编译通过不能代替目标系统运行验收。整体 P1–P3 目标保持进行中。

## 架构与能力边界

`checkpoints/activity.rs` 的 `registered_run`、`registered_terminal` 和 `registered_source_ready` 统一完成任务回执归属、工作区与账本身份、完成状态、重叠区间和恢复屏障检查。平台模块仅提供文件锁和账本，避免将登记规则复制到 Windows 后端。macOS/Linux 的生产入口调用该共用策略；Windows 的生产入口继续保持原有关闭状态，专项测试直接验证内部策略。

历史区间核验现在使用可返回错误的 `wait_exclusive`，保留底层锁失败信息，不再把所有错误都解释成工作区繁忙。测试范围清理先释放锁句柄，再删除专用测试目录，适配 Windows 的删除共享约束。

`activity/native.rs` 的工作区 epoch、原生分支绑定和接纳围栏现已在 Windows 编译。恢复后的已知旧 ID 和未知恢复 ID 都不能移用；新分支需匹配工作区、宿主、Provider、账号实例和会话。新上下文必须刷新文件状态。`restore/publication.rs` 和 `restore/completion.rs` 也在 Windows 编译同一套事务发布及收尾策略，公开协调入口和启动收尾仍由现有系统能力门槛控制，没有由此打开恢复操作。

## 新增测试

`activity/registration_tests.rs` 使用各系统实际 Git、HostStore、文件锁及账本，覆盖：

- 不存在、错误会话、错误命令类型的任务回执不能登记活动；
- 活动完成、宿主重开和精确账本地址核验，拒绝更改归属或路径；
- Agent 与终端的历史重叠、异常结束，以及之后独立执行区间的区分；
- 锁句柄释放后仍有效的持久恢复屏障及显式补偿解除；
- Windows 专项断言公开入口仍关闭，不因内部实现可用而误报能力。

既有原生上下文专项改为使用相同内部登记策略，可直接在 Windows 运行其工作区/账号/会话隔离、失效 ID、分支绑定、异常 epoch 和实际子进程退出用例。

`activity/native/release_tests.rs` 新增三个共用父测试及一个子进程入口，直接使用平台的受保护账本，覆盖：

1. 缺失授权、epoch/分支/宿主/阶段/上下文/工作区证明不一致或摘要格式无效时，保留屏障及零条解除回执，终端不能进入。
2. 解除成功后新任务持有共享租约时仍能确认同一回执；拒绝不同摘要，保持单条回执和原 epoch，保留后续文件编辑。旧上下文被拒绝，新上下文需刷新文件。
3. 在屏障更新和解除回执写入后分别让独立进程直接退出，重开后验证事务回滚和保护仍在；完整提交后退出则确认现有回执，不重复递增版本。之后重复确认仍只有一条回执。

这些测试验证工作区全局账本的内部协议；完整宿主发布及公开操作另由实际客户端恢复验收覆盖。Windows 上尚未运行的测试不会计作成功。

## 本轮验证

- macOS 活动/上下文专项：**20 通过、4 明确忽略、0 失败**，日志 `work/agent-install-research/windows-admission-mac-tests-final.log`。其中子进程入口由父用例实际执行；性能专项仍需显式调用。
- macOS 完整 Rust：**505 通过、33 明确忽略、0 失败**，日志 `windows-admission-mac-rust-full.log`。
- 实际 Ubuntu 24.04 ARM64 完整 Rust：**504 通过、32 明确忽略、0 失败**，日志 `windows-admission-linux-rust-full.log`。包含新增登记和保护解除测试。
- Windows x64 测试程序编译、链接和非测试 library 检查通过：`windows-admission-cross-link-final.log`、`windows-admission-windows-production-check.log`。受保护账本用例与公开入口关闭断言均已编译，尚无 Windows 执行证据。

macOS/Linux 实际客户端回归结果及源文件摘要另存于 `work/agent-install-research/windows-admission-result.json`。官网使用指南继续明确 Windows 暂不提供联合恢复，公开能力范围未改变。本批没有替换生产安装包、更新公共下载源、发布插件或部署服务器。

下一步仍需 Windows 文件属性/命名流策略、清理接入和实际 Windows App/IPC/PTY/恢复验收；其他安装备选方式、真实多账号订阅额度及最终发布缺口继续见 P1–P3 跟踪表。
