# Windows 共享文件事务接入

Windows 文件后端现已接入与 macOS/Linux 相同的持久移动日志和反向补偿状态机。此为内部实现的推进，Windows 的公开活动接纳、原生上下文接纳和联合恢复入口仍未开放；整体 P1–P3 目标尚未完成。

## 实现与边界

`restore/writer/transaction.rs` 负责持久化 `planned → moved → reversing → reversed`，操作前写入意图，重开后按两端实际身份检查未确认移动。平台后端只处理固定目录下的检查、准备和拒绝覆盖移动，前向和补偿都接收预期对象身份与内容。Windows 使用完整卷及 128 位文件 ID，macOS/Linux 的既有日志字段保持兼容。

Windows 后端限制 Git 写入地址为 `index` 和 `index.lock`，拒绝路径别名、备用数据流地址和重解析点；恢复时缺失的暂存目录不会重新创建。准备内容在移动前校验哈希，所有目标文件先准备再修改项目；未验证的可执行模式和符号链接明确拒绝。目录必须为空才可移动。

新准备的文件和目录发布到项目时，根据目标父目录推导继承 DACL，校验当前用户能完成后续操作，移动后设置并复核继承结果；父目录权限发生变化则保留日志并停止。原文件备份及反向移动保留对象原有 ACL。权限策略由独立的 `windows/inheritance.rs` 承担，不把权限计算放进通用事务状态机。Windows 实际 ACL 和文件/目录同步行为仍须在目标系统验证。

本轮交叉编译发现，使用 `#[path]` 选择 Windows 后端后，其中的默认测试模块解析到了 Unix 的 `writer/tests.rs`。现已显式指定 `windows/tests.rs`，确保编译的是 Windows 后端用例。保留原编译失败日志 `windows-writer-cross-link-recheck.log`，修复后的编译和链接结果见 `windows-writer-cross-link-portable-final.log`。

## 新增共享事务测试

三项测试使用各平台真实文件系统后端、Git、SQLite、实际日志及生产补偿函数，显式准备内部中断意图，不绕过或宣称公开 Windows 恢复可用：

1. 工作区文件和原始 Git index 共四步移动后，将最后一步留在 `planned`，重开宿主并执行启动恢复，再显式补偿；验证文件、原始 index、HEAD、全部反向回执及重复补偿。
2. 原文件已备份后，用户在原地址创建新文件；补偿拒绝覆盖，保留两份内容和恢复保护。用户显式保存冲突文件后，再次补偿恢复原对象。
3. 反向移动完成但回执仍为 `reversing`；原文件之后被编辑，重开并补偿只确认该移动，不覆盖后续编辑。

Windows 另有四项后端测试和四项权限继承测试，覆盖完整文件身份、固定句柄下内容校验、备份回移、碰撞、非法地址/模式、丢失暂存目录、新文件继承权限、原对象 ACL 保持及父权限变化/拒绝。它们已编译链接，尚未在 Windows 运行。

## 本轮证据

- macOS 新增三项共享事务测试实际通过，日志 `windows-writer-shared-mac-serial.log`。
- macOS 完整 Rust 回归 **498 通过 / 32 明确忽略 / 0 失败**，日志 `windows-writer-mac-rust-final.log`。采用四个测试线程，未修改测试断言或超时限制。
- 实际 Ubuntu ARM64 完整 Rust 回归 **497 通过 / 31 明确忽略 / 0 失败**，日志 `windows-writer-linux-rust-final.log`，包含上述三项测试。
- Windows x64 生产 library 检查、测试程序编译及链接通过，日志 `windows-writer-windows-production-check.log` 和 `windows-writer-cross-link-portable-final.log`。这些均不是 Windows 运行证据。
- macOS 和 Linux 实际 Tauri/WebKit 客户端、公开 IPC、真实 Git/SQLite 及持久协议 CLI 验收均通过，结果 `windows-writer-mac-native-result.json` 和 `windows-writer-linux-native-result.json`。覆盖文件/index 联合恢复、原历史与未跟踪文件、原生分支发布、强退重启、删除来源后的救援补偿及保护期间 PTY 拒绝。协议 CLI 不代表互联网模型回答正确性。

macOS 首次完整回归没有通过（479 通过、16 失败、32 忽略），日志保留为 `windows-writer-mac-rust-full.log`。当时多个新进程停在加载阶段，采样可见测试进程尚未进入执行代码，系统安全服务 CPU 占用较高；停止本轮滞留的测试辅助进程后继续检查。系统恢复后，三项专项及上述完整回归通过。初次结果未计作成功，亦未通过放宽断言掩盖失败。

官网使用指南仍明确联合恢复适用于 macOS/Linux、Windows 暂不提供；当前公开能力范围未变化，因此保留此说明。机器证据见 `work/agent-install-research/windows-writer-result.json`。本阶段没有替换生产应用、更新公共下载源、发布 npm 或部署服务器。

## 后续验收门槛

仍需取得 Windows 实际文件系统的权限继承、文件/目录同步、命名流和只读属性策略证据，以及各中断位置、实际进程终止后的补偿。随后完成 Windows 活动/原生上下文接纳、清理与完整 App/IPC/PTY 验收，才能开放该系统的公开联合恢复操作。真实多账号订阅额度与整体最终发布等其他缺口继续见 P1–P3 跟踪表。
