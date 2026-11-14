# Windows 活动账本与持久回滚日志

本轮把此前独立的 Windows 私有文件与范围锁接到共享活动账本后端。后端已实现并编译；Windows 的公开 Agent/PTY 活动接纳、原生上下文版本和文件恢复入口仍未开放，不能把这一阶段当作完整 Windows 恢复能力。

## 模块与所有权

`checkpoints/activity/platform.rs` 保存各平台共用的活动开始、结束、重叠标记、异常退出对账、恢复屏障检查和表结构。Unix 的文件权限、flock 和 WAL 连接集中到 `activity/platform/unix.rs`，保留原有真实终端及 Agent 租约语义；Windows 的 `platform/windows.rs` 组合私有目录、工作区范围锁与受保护 SQLite 连接，不复制活动调度逻辑。

Windows 准备使用独立的 `worktree-runtime-private-v1` 命名空间，优先使用 USERPROFILE。不会接管旧的继承权限目录。工作区锁仍覆盖整个活动生命周期；独立的 `ledger.lock` 只在短暂数据库连接期间持有独占范围，跨实例串行化账本访问，不串行化 Agent 任务。

## SQLite 文件边界

数据库及 `-journal` 均由句柄相对的私有文件 API 创建，验证所有者、受保护 DACL、普通文件和单一硬链接，并在整个连接期间保留禁止删除共享的句柄及祖先目录。新的 `ledger_vfs.rs` 只允许打开已准备的这两个文件，不允许临时数据库、其他文件或附加数据库。原生文件打开去掉 CREATE 标记，并通过 `SQLITE_FCNTL_WIN32_GET_HANDLE` 读取 SQLite 实际持有的句柄，与预先固定的完整卷/128 位文件身份比较；不依赖 Windows 下未经证明的 SQLITE_OPEN_NOFOLLOW。

Windows 使用 PERSIST 回滚日志及 FULL 同步，临时存储保留在内存。若存在 WAL/SHM 或数据库头声明 WAL 模式，则保留数据库与日志并拒绝继续，避免丢弃潜在未检查点事务。连接的 authorizer 禁止附加数据库和切换到其他日志模式。

崩溃后的 SQLite 热日志恢复可能要求删除日志。VFS 将本日志的删除转换为对已固定文件的截断与同步，其他路径的删除全部拒绝；因此既能恢复事务，又不需要放开日志路径的替换窗口。连接守卫拥有 VFS，关闭顺序是 SQLite → VFS → 私有文件/目录 → 数据库串行锁。守卫只提供不可变 Connection 视图和借用事务方法，不提供能将 Connection 换出的 DerefMut。

## 当前证据

- macOS 与实际 Linux 的可移植 VFS 专项各 **4 通过 / 1 明确忽略 / 0 失败**。忽略项是由父测试实际启动的子进程入口。父测试先提交 64 行基线，再由独立进程更新、将脏页刷到数据库、确认有效热日志、等待父进程强制终止；重开后确认全部恢复为原值、完整性检查通过，日志 inode 保持不变。此为实际 SQLite 与操作系统进程测试，不是 Windows 文件身份验证证据。
- macOS 与实际 Linux 的完整检查点回归各 **147 通过 / 8 明确忽略 / 0 失败**。包括既有跨实例活动、原生上下文、文件/index 联合恢复、补偿和清理用例。
- Windows x64 测试程序已编译、链接。新增受保护账本、硬链接/WAL 拒绝、共享活动重叠、异常区间关闭和持久恢复屏障测试已编译，尚未在 Windows 系统运行。
- macOS 和 Linux 实际 Tauri/WebKit 客户端的联合恢复回归均通过，分别在 `2026-11-08T22:17:03.503Z`、`2026-11-08T22:17:35.936Z` 完成。生产 App/公开 IPC、真实 Git/SQLite、持久协议 CLI 子进程覆盖文件与原始 index、原未跟踪文件和历史保留、精确原生分支、实际强退重启、删除来源后的救援补偿与保护期间 PTY 拒绝。原生 CLI 是受控夹具，不是互联网模型内容正确性测试。
- 最终机器证据为 `work/agent-install-research/windows-ledger-result.json`，另存两份 `windows-ledger-{mac,linux}-native-result.json`；报告分别记录平台、时间、源文件摘要和实现/开放边界。

本轮没有更新用户已安装的应用、公共下载源、npm 或服务器。下一步仍是 Windows 句柄相对文件事务及补偿、原生上下文接纳/发布和实际 Windows 客户端验收。
