# CLI 隔离版本保留与回收验收

## 2026-11-09 Windows 实际回收修正

在隔离 Windows 11 ARM64 中，旧版回收首次实际运行有 5 项失败，原因是 Windows 不允许移动仍打开归属文件句柄的目录，即使句柄共享标志允许删除。错误定位日志 `work/qa-vms/windows-portable-focused.log` 保留。

回收在独占归属锁下同步写入 `reclaiming` 标记，再关闭句柄、移动目录和删除。启动器读取到该标记明确拒绝启动；旧版本读取器拒绝未知归属字段，同样保守失败。已有读者仍阻止获取独占锁，存活子进程检查、七天退役保留期、安装操作锁及当前代保护继续生效。同步写入失败不进入移动阶段，进程中断后下一轮可继续回收。新增中断标记拒绝启动及恢复回收测试。

另用每 Agent 固定的 `launch.lock` 保护“定位目录到取得归属使用锁”的短暂区间；该锁位于版本目录外，不随版本移动、删除或替换。回收持独占锁直到删除结束，避免删除过程归属文件已消失时被误认为未纳管的旧安装。正常执行仅在取得实际使用许可前短暂持共享锁；跨进程安装操作仍独立。新增归属文件已删除但目录尚在时拒绝新启动、读者接纳阻止回收，以及真正未纳管旧安装保持可用的断言。该锁结束时显式解锁，避免 Unix fork 继承描述符延迟释放。

安装激活时，版本探测子进程已退出，暂存目录尚未发布到 PATH/当前回执，且跨进程安装操作锁仍被持有；在这个边界关闭安装自己的暂存使用句柄，再移动目录。失败清理同样先关闭自己的使用句柄，避免 Windows 上因自身句柄造成残留。

修复后实际 Windows 版本回收 **7 通过、1 辅助入口忽略**，Agent 协议 **25 通过、10 显式实时环境忽略**，OAuth **2 通过**。日志 `work/qa-vms/windows-tombstone-focused.log`。macOS 回收专项 **11 通过、2 辅助入口忽略**，日志 `work/qa-vms/macos-generation-tombstone.log`；Linux 完整后端 **516 通过、33 显式忽略**，日志 `work/qa-vms/linux-tombstone-full-rust.log`。Windows 完整回归仍在继续，未将专项通过当作全部安装方式或完整客户端已验收。

## 2026-11-09 操作锁释放修正

Windows 文件策略批次的 Linux 完整回归暴露一项真实误报：前一次回收已经返回，下一次安装仍提示“正在安装或清理”。原失败日志保留为 `work/agent-install-research/windows-streams-linux-rust-initial.log`（507 通过、1 失败、32 忽略）。并发 fork 可在 exec 之前暂时继承同一 open-file description；仅关闭宿主自己的 `CLOEXEC` 描述符，不能立即释放该描述上的操作锁。

新增确定性的真实 fork 回归：子进程只使用 async-signal-safe 系统调用等待管道，保留继承描述符；父进程结束操作后立即开启下一操作，并在断言前收割子进程。修复前该用例在 macOS 明确失败，日志 `windows-streams-operation-lock-reproduction.log`。操作租约现于析构时显式解锁，之后再关闭文件；CLI 读者租约、实际子进程使用记录和回收条件保持原有独立寿命。未采用扩大超时或忽略失败的方法。

修复后 macOS 版本保留专项 **10 通过、2 个子进程入口忽略、0 失败**，包括上述继承重现和实际孤儿子进程保护，日志 `windows-streams-operation-lock-fixed.log`。同批最终 macOS/Linux 完整回归、Windows 编译及官方 Codex 原生安装/更新/检测/重放/移除结果汇总在 `work/agent-install-research/windows-streams-result.json`。以下保留此前完整策略的原始验收范围。

## 范围

补齐隔离安装一直保留旧代目录的磁盘增长问题。归属、进程使用许可和回收策略独立放在 `cli_install/generations.rs`；共享安装任务状态机、系统包归属和前端组件职责保持独立，原生命令签名不变。完整设计见 `../cli-package-manager-design-2026-11-09.md`。

当前入口引用的版本始终保留。新隔离版本需要有效归属文件，首次观察到退役后再保留七天；只在无共享使用锁、无可能存活的已登记子进程时回收。运行/查询、空闲连接、账号登录及终端均取得版本许可。交互和后台终端的 PATH 也加入当前托管 CLI，无需额外全局安装。

安装和回收使用每 Agent 的跨进程操作锁；回收先将目录移到同 Agent 的垃圾目录，再删除，异常退出后可重试。当前安装回执、账号配置、项目、外部程序及 Homebrew/WinGet 安装目录不参与该回收。无归属旧目录、损坏记录、符号链接、时钟倒退或启动绑定前崩溃等不确定情况继续保留。没有根据目录 UUID 推测历史所有权。

## Rust 与工作区

- 完整 Rust：**462 通过、29 显式忽略、0 失败**，文档测试阶段通过，日志 `work/agent-install-research/generation-retention-rust-regression-final.log`。
- 最后补充“保留期从退役而非安装开始”的断言后，版本回收专项 **9 通过、2 个子进程入口忽略、0 失败**，日志 `generation-retention-final-policy.log`。这两个入口由跨进程/崩溃专项实际拉起，不是未运行的功能场景。
- 专项验证真实独立进程的共享文件锁、宿主无析构退出后子进程仍存活时保留/子进程退出后回收、丢弃查询等待者后监督任务继续持有版本直到实际超时终止与收割、多读者、安装互斥、当前/近期/无归属/损坏保护、链接不跟随、垃圾目录重试和时钟保护。
- 首次完整回归有 1 项新增测试失败：并发测试负载下，700ms 测试期限在 PID 标记落盘前结束。日志 `generation-retention-rust-regression.log` 保留。将该压力场景改为 15 秒实际查询期限并扩大就绪观测后，完整回归通过；没有改变产品查询期限来掩盖该测试问题。
- 工作区 `pnpm check` 和 `pnpm test` 通过，桌面 **199 项**，服务端 **24 项**与 **1 项 Redis 环境跳过**。日志 `generation-retention-workspace-{check,tests}.log`。

## 官方 npm 与实际原生后台

`scripts/verify-cli-matrix-native.mjs` 增加可选保留策略验收，通过独立 Tauri 标识运行实际 macOS WebKit、生产安装组件与原生 IPC，在隔离目录安装官方 `@openai/codex` **0.167.0** 并执行同版本更新、探测、幂等重放和卸载。没有调用模型、登录或改动全局安装。

仅对该隔离实例的归属文件修改创建/退役时间，模拟超过七天；后台仍使用生产的实际 60 秒周期，三个阶段分别等待 70 秒。确认：

1. 更新前打开的真实交互 PTY 持有旧版本，更新后旧版本及当前版本均不会被后台删除。
2. 激活完成没有遗留待启动的安装使用记录；关闭 PTY 后，旧版本被后续实际后台周期回收，当前版本保持可用。
3. 移除当前入口后，已超过保留期的卸载版本也被后台回收。

结果 `work/agent-install-research/generation-retention-native-result.json`，时间 `2026-11-08T18:19:06.272Z`，日志 `generation-retention-native.log`。用户配置/Shell 文件摘要保持一致。该证据是 macOS 的真实官方 npm 安装与后台行为，不是 Windows/Linux 或官方所有安装方式的证据，也没有实际等待七天。

## 后续验证与发布边界

后续已补实际 Linux ARM64 Ubuntu/WebKit/原生 IPC 证据：官方 Codex 0.167.0 的安装、更新、检测、幂等重放、移除，以及三个实际后台周期下的 PTY/当前代保护和退役回收通过。结果 `linux-generation-retention-native-result.json`，时间 `2026-11-08T18:55:23.674Z`，详见 [Linux 原生验收](linux-native-2026-11-09.md)。下文记录此前阶段的验证范围，不将后补单项扩展为 Linux 全部能力已通过。

Windows x64 的 `cargo xwin check --target x86_64-pc-windows-msvc` 已通过，覆盖本次新增文件锁和进程存活接口的目标编译。首次遗漏项目已有 `llvm-rc` 路径导致构建脚本失败；补上 `.tools/bin` 后通过，日志 `generation-retention-windows-check-final.log`。现有 Windows 检查点未启用路径仍产生平台未使用代码警告；编译通过不等于 Windows 真机恢复、安装或回收验收。

官网使用指南已同步保留期和内置终端的使用说明，本地生产构建通过。Chrome 中指南桌面/390px、首次与再次加载、WebGL 降级全部通过，无脚本错误；移动指南截图已实际查看，日志 `generation-retention-website-verification.log`。

`scripts/verify-connection-pool-native.mjs` 将受控 CLI 放在带归属记录的隔离版本目录中，使用真实 macOS WebKit/IPC 回归任务、复用、权限变化、失败/崩溃/取消及实际 122 秒到期。新增直接读取使用记录的断言：空闲保活仍绑定实际子 PID；到期后旧 PID 已退出，使用记录也消失。结果 `connection-pool-native-result.json`，时间 `2026-11-08T18:22:10.601Z`，日志 `generation-retention-pool-native.log`。受控协议子进程不是互联网模型性能证据。

当前已安装应用仍为此前实际验收的 0.1.16 生产构建；本批回收改动尚未替换 `/Applications/Lumo.app`、更新公共下载源、发布 npm 或部署服务器。整体 P1–P3 仍有 Windows/Linux、WinGet 与真实订阅账号的验收缺口，不能据此标记全部完成。
