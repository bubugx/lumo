# 并发执行停顿的 SQLite 锁修复

## 现场与原因

群聊原生验收间歇出现成员输出已经结束、宿主团队却没有继续推进的情况。复现位置不同，曾出现在返工、补充后规划和目标轮次，因此不能按单一角色或协议回执缺失处理。

失败现场在清理测试进程前运行 macOS `sample`，保留 `work/agent-install-research/host-team-native-failure.sample`。栈中一个线程关闭检查点读取连接，停在 `sqlite3_close → unixClose → sqlite3_mutex_enter`；另一个线程关闭 WAL 连接，停在 `sqlite3WalClose → unixLock → unixIsSharingShmNode → unixEnterMutex`。其他线程在连接打开时的 `findReusableFd → unixEnterMutex` 等待。它同时阻塞团队读取、事件回放和快照保存，不是单纯模型推理时间长。

原依赖 `rusqlite 0.38.0 / libsqlite3-sys 0.36.0` 捆绑 SQLite **3.51.1**。该版本 `unixClose` 先获取全局 Unix 锁再获取 inode 锁，而锁检测路径可能在持有 inode 锁时请求全局锁，与现场相符。SQLite [3.51.2 官方变更](https://www.sqlite.org/changes.html#version_3_51_2) 明确修复此 POSIX 锁检测死锁；[3.51.3](https://www.sqlite.org/changes.html#version_3_51_3) 又修复 WAL-reset 数据库问题。

本次升级到 `rusqlite 0.41.1 / libsqlite3-sys 0.39.1`，实际捆绑 **SQLite 3.54.1**，包含上述修复。继续静态捆绑，不依赖用户系统 SQLite；保留原 WAL、事务、同步和 busy_timeout 设置。未通过自动重发任务、延长协议等待、关掉检查点或弱化同步保证来绕过问题。升级使用同一 SQLite 文件格式，不修改用户业务数据或执行迁移。

## 回归方式

`host_store::tests::bundled_sqlite_concurrent_wal_open_close_keeps_host_progressing` 校验捆绑版本包含必要修复，并在独立子进程中让八个线程并发执行真实命令登记、状态迁移、回执查询和事件回放，共 320 个命令、960 个事件，反复打开和关闭 WAL 连接。父进程设置 25 秒上限；若再发生内部互斥死锁会终止隔离子进程并报告失败，不会挂住整个 CI。

原生团队脚本额外增加 12 个连续会话完成交接，随后继续额度失败、补充、目标/循环和强制退出恢复。失败自动采集栈后才清理隔离宿主，避免销毁唯一现场。压力测试验证本机实际 App/store/SQLite/stdio 交接，不能据此承诺所有环境绝不发生停顿。

验收日志：`sqlite-lock-regression.log`、`gstack-rust-regression.log` 与 `gstack-team-native-final.log`。状态以这些最终命令结果为准；旧失败与诊断样本保留供复查。

升级后有界并发回归在 0.98 秒完成，完整 Rust 默认回归 **324 项通过、22 项忽略、0 项失败**。实际 macOS 客户端团队全链路随后连续两轮通过，每轮包含 12 个额外会话交接，以及并行、返工、失败取消同伴、补充重排、目标/循环和真实强制退出恢复。两轮日志分别为 `gstack-team-native-final.log`、`gstack-team-native-confirmation.log`，最后一次时间为 `2026-11-08T06:28:48.940Z`。
