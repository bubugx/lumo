# Windows 私有暂存与活动锁基础

后续进展：私有 SQLite 连接、持久回滚日志 VFS 和共享活动账本后端现已接通，见[Windows 活动账本](windows-activity-ledger-2026-11-09.md)。下文保留本阶段原始边界与证据；Windows 公开接纳、文件恢复及原生验收仍未完成。

本批在[句柄读取底座](windows-checkpoint-capabilities-2026-11-09.md)之上实现私有权限、暂存目录及 Windows 范围锁协议。私有目录已接入 Windows 检查点普通文件暂存；范围锁已实现和编译，但**尚未接入完整跨实例活动账本、原生上下文 epoch 和恢复事务**。整体 P1–P3 仍未完成。

## 权限与目录

`checkpoints/windows/security.rs` 从进程令牌取得当前 SID，构造受保护的自相对安全描述符。新目录和记录只授予当前用户、SYSTEM、Administrators 完整访问；不隐式修改已有路径的所有者或 ACL。

`permissions.rs` 是与系统调用分离的二进制权限策略，检查所有者、受保护且存在的 DACL、ACE/SID 长度、偏移、类型和有效完整访问。拒绝 Everyone/Users 等其他主体、空 DACL、仅供后代继承的当前用户授权、未知条件或对象 ACE，以及损坏记录。Unix 的 root 与 Windows 的 SYSTEM/管理员具有对应的系统特权边界，未声称能防御这类系统特权用户。

`PrivateDirectory` 使用已有的句柄相对打开基础，直接以权限描述符创建目录，不经过“先公开创建再修改权限”的窗口。已有目录需要通过当前所有者、ACL、真实目录和重解析点检查；普通记录还拒绝多重硬链接。`PrivateFile` 保留目录的共享所有权，防止锁文件逃逸后提前释放祖先句柄。

Windows 检查点改用独立的 `checkpoint-spool-private-v1` 目录。旧的 `checkpoint-spool` 可能继承了宽权限，继续保留原状，不接管、修改权限或清理旧内容；新目录若已被不合规路径占用则明确失败。恢复救援的暂存路径使用同一命名常量，但 Windows 公开恢复入口仍未开放。

## 暂存清理归属

此前 `Spool` 在独占创建目录之前就建立清理 guard；创建失败时也可能对同名目录执行清理。现仅在独占创建成功后构造 guard，因此创建冲突不会删掉其他目录内容。Windows guard 负责先关闭自己的目录句柄，再清理自己创建的暂存路径；macOS/Linux 使用同一归属生命周期。

## 锁协议

`admission.rs` 管理平台无关的状态转换，`lock.rs` 只实现 `LockFileEx/UnlockFileEx` 范围操作，避免把 Windows API、活动账本和恢复策略混为一体。

- byte 0 是独占接纳锁，byte 1 是活动共享/独占锁。正常活动持有共享范围，恢复持有两个独占范围。
- 独占降为共享时，先保留接纳锁，再释放/重取活动范围，最后释放接纳锁。其他遵守协议的实例不能进入 Windows 两次调用之间的空隙。
- 不做丢失保护的共享升级。降级或释放失败后进入失败态，保留剩余锁直到关闭所属文件句柄；不会对外报告一个实际上已失去保护的共享租约。
- 句柄没有继承标记，进程终止时由操作系统释放范围；原生测试包含实际子进程持锁和被终止后的释放检查，尚待 Windows 执行。

这不是完整 Windows 活动锁后端。当前公共 `activity::run/terminal/source_ready`、原生上下文和恢复/清理的平台门槛没有扩大。下一步仍需将文件锁、私有 SQLite 文件及 WAL/SHM、活动账本和恢复屏障接成完整闭环，并进行 Windows 原生验收。

## 验证

- macOS 检查点：**143 通过、7 显式忽略、0 失败**；日志 `work/agent-install-research/windows-private-mac-checkpoints.log`。
- 实际 Ubuntu 24.04 ARM64 VM 检查点：**143 通过、7 显式忽略、0 失败**；日志 `windows-private-linux-checkpoints.log`。
- 上述包含四项名称/目录记录测试、三项权限策略测试、三项范围锁状态转换测试和两项实际暂存归属/清理测试。后两项在真实 macOS/Linux 文件系统执行；范围锁使用所有权模型，不是 Windows 系统调用执行。
- `verify-restore-coordinator-native.mjs` 在 macOS 和 Linux 均重新构建并启动隔离的实际 Tauri/WebKit 客户端，通过生产 App/公开 IPC、真实 Git/SQLite 和持久 CLI 协议夹具验证文件/暂存区联合恢复、原历史与未跟踪文件保留、恢复后的任务、实际 SIGKILL/重启、独立救援补偿及屏障期间真实 PTY 拒绝。报告为 `windows-private-{mac,linux}-native-result.json`，日志为 `windows-private-{mac,linux}-native-restore.log`。CLI 是受控协议进程，不是互联网模型正确性证据。
- Windows x64 测试程序编译/链接见最终日志 `windows-private-cross-link-final.log`。新增私有目录、硬链接、范围锁互斥、进程终止释放、旧目录兼容等原生测试已编译；**尚未 Windows 原生运行**。符号链接权限用例及子进程入口继续明确忽略，由对应宿主验收显式调用。

最终机器报告为 `work/agent-install-research/windows-private-result.json`。本批没有替换 `/Applications/Lumo.app`，没有公共客户端、插件或站点发布。
