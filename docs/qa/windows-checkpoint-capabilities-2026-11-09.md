# Windows 检查点文件能力底座

整体 P1–P3 保持进行中。本批实现并接入 Windows 的普通文件安全读取、目录枚举与工作区身份；**不表示 Windows 写入恢复已完成，也不表示已在 Windows 执行验收**。

后续已补充受保护的私有目录/文件、Windows 检查点暂存接入与双范围活动锁协议，见[私有存储与锁验收](windows-private-storage-2026-11-09.md)。下文属于只读底座阶段的证据；完整活动账本和事务写入仍未接通。

## 实现边界

`checkpoints/windows` 独立承载 Windows 文件系统能力，调用方仍使用原有检查点领域入口，不在快照、预检和活动登记中各维护一套 Win32 规则。

- `names.rs`：平台无关的组件/相对路径、`FILE_NAMES_INFORMATION` 与 `FILE_NAME_INFO` 解码。拒绝设备名称、备用数据流、路径跳转、尾部空格/点、无效 UTF-16、越界/截断记录和绕过长名称的 8.3 别名。检查点相对路径不能进入 `.git`。
- `handles.rs`：从磁盘/共享根句柄逐级 `NtCreateFile(RootDirectory)` 打开目录；禁止任意设备命名空间。每次只传一个已验证的名称，不拼接路径重新打开目标。
- 使用 `OBJ_DONT_REPARSE`、`FILE_OPEN_REPARSE_POINT` 和句柄属性检查拒绝重解析点，包括符号链接、目录联接及云文件占位符；保存全部祖先句柄，读取期间不允许写入/删除共享，防止祖先被替换或改成联接。已有写入者会导致本轮读取失败，不接受变化中的快照。
- 实际打开后的长名称与请求名称再次比较；ASCII 大小写可等价，其他 Unicode 拼写必须与 Git 记录一致。不能依赖 Unicode 猜测或 8.3 简名跨越 Git 内部目录保护。
- 普通文件按显式偏移有界读取，复核长度、删除状态、最后写入及变更时间与类型；同一句柄重复读取不依赖共享游标。目录通过句柄枚举，逐项检查实际类型，限制为 20,000 条。
- `FILE_ID_INFO` 保留卷序列号与完整 128 位文件 ID，不截断 ReFS ID。Windows 工作区活动作用域的指纹现包含实际根/Git 目录身份，替代原来的空值。

接入点是 `git::safe_read`、`git::read_bounded`（含 Git 索引）、Windows `preflight::actual` / `directory_entries`，以及 `activity::discover`。普通文件读取不再依赖旧的“拼接路径、canonicalize 检查、重新打开文件”窗口。已有符号链接快照的文本捕获逻辑不属于本次普通文件句柄读取的完成声明。

`restore/coordinator.rs` 两个公开写入入口及活动恢复/清理的平台门槛保持原状。Windows 仍明确拒绝恢复，不能凭只读预检通过进入事务。

## 当前验证

- macOS 检查点回归：`cargo test --lib checkpoints:: -- --nocapture`，**135 通过、7 显式忽略、0 失败**，日志 `work/agent-install-research/windows-capability-mac-checkpoints.log`。
- 实际 Ubuntu 24.04 ARM64 VM 的同一检查点回归：**135 通过、7 显式忽略、0 失败**，日志 `windows-capability-linux-checkpoints.log`。包括四项新的 Windows 名称/记录边界测试；不是 Windows API 的运行证据。
- Windows x64 `cargo xwin test --locked --no-run --lib --target x86_64-pc-windows-msvc` 已编译并链接测试程序 `target/x86_64-pc-windows-msvc/debug/deps/lumo_lib-14c77bda96d4ad46.exe`；最终日志与结果见 `windows-capability-test-link-final.log` / `windows-capability-result.json`。不得将 `--no-run` 当作 Windows 原生执行。
- 新增四项 Windows 原生测试，覆盖祖先/文件锁定与读取上限、重复读取、缺失/阻塞/目录枚举、文件身份与替换、备用数据流。另有一项需要开发者模式或符号链接权限的明确忽略测试。它们已编译入 Windows 测试程序，**尚未实际运行**。

本次改动未重新安装本地 macOS 应用、更新公共下载源、发布 npm 插件或部署服务器；现有本地安装仍是之前验收的 0.1.16。

## 完成 Windows 写入恢复仍需

1. 基于句柄、当前用户 SID 和受保护 DACL 的私有活动目录/暂存目录；拒绝不可信所有者、宽权限、重解析点和硬链接记录文件。
2. Windows 跨实例共享/独占活动锁及可靠的锁转换，接入持久活动账本、原生上下文 epoch 和恢复屏障。
3. 同卷、不覆盖的句柄相对事务移动；持久步骤、目录身份、索引替换、补偿与掉电/崩溃恢复策略，以及 Windows 文件/链接权限语义。
4. 真实 Windows 文件系统/进程测试和完整 App/IPC 验收，含联接竞争、短名称、重叠任务、真实 PTY、五个退出位置、救援与清理。仅在这些能力与证据齐备后才能打开 Windows 恢复入口。

这些仍是原目标内的未完成工作，未降为后续可选项。
