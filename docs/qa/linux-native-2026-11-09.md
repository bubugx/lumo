# Linux ARM64 原生验收

整体 P1–P3 保持进行中。本文件记录实际 Linux 环境，不将 macOS 或 Windows 交叉编译结果替代原生执行。

## 隔离环境

- 本机官方 Lima 2.3.0 / Apple Virtualization，Ubuntu 24.04 ARM64，实际 Linux 6.8 内核，4 CPU / 8 GiB。实例 `lumo-linux-arm64`，配置在 `work/qa-vms/lumo-linux-arm64.yaml`。
- 无宿主目录挂载、无 SSH agent 转发，只显式复制源码、公共依赖元数据及构建资源。没有复制宿主账号、用户配置、`.env` 或模型凭据。
- Lima 官方压缩包及 Ubuntu 官方 cloud image 均核对 SHA256；实际安装 Rust 1.99.1、Node 24.22.2、pnpm 10.33.0，以及 GTK/WebKit、Xvfb、SQLite 和中文字体。
- 图形验收使用虚拟显示中的实际 Linux WebKit 与 Tauri 原生 IPC。协议夹具仍只是本地执行/恢复证据，不是互联网模型和订阅账号证据。

## 编译中发现的问题

1. 缺少或无效的 `SHELL` 原先总回退到 `/bin/zsh`，Ubuntu 默认未安装它。现 macOS 继续回退 `/bin/zsh`，其他 Unix 回退 `/bin/sh`，终端与 CLI 探测共用策略；补充回归覆盖无值、空值、相对或不存在路径。
2. 默认 `aarch64-unknown-linux-gnu` 编译在上游 `gemm-common` 0.19.0 的 FP16 向量汇编失败。仓库保留原 MIT 许可和经官方 Cargo checksum 验证的原始源码，只有四个函数添加 `target_feature = fp16`；未设置全局 CPU/FP16 编译参数，继续保留原运行时分派。补充 Candle CPU F32/F16 矩阵乘法测试，不下载模型。来源和移除条件见 `apps/desktop/src-tauri/vendor/gemm-common/LUMO-PATCH.md`。
3. 最初传输源码时 macOS tar 生成 AppleDouble `._` 元数据，Tauri 将 capabilities 中的元数据误当 JSON。隔离副本已清理这些传输附属文件，后续 archive 禁用扩展属性；未修改 Tauri 的权限配置来规避错误。

原始失败日志分别保留为 `linux-native-rust-regression.log` 和 `linux-native-rust-regression-arm-fix.log`。Linux 前端依赖独立通过 pnpm frozen lockfile 安装，见 `linux-ui-pnpm-install.log`，未复用 macOS node_modules。

## 快照性能修复

Linux 桌面测试首轮 198 项通过、1 项超时。该失败不是读取插件源码，而是大型工具快照裁剪耗时超过默认 5 秒；日志 `linux-desktop-tests.log` 保留。`remoteSnapshot.ts` 原先每次裁剪一个字段都重新 JSON 序列化并 UTF-8 编码整份文档，导致大量重复工作。现只完整测量一次，再按被删除节点或变更字符串的实际 JSON 字节差额更新；保留原裁剪次序、当前会话优先、工具/队列标识和审批数据。新增 Unicode、JSON 转义、代理对切分和会话删除的边界测试。

同一 Linux VM、Node 24.22.2，对 11,523,324 字节输入交替顺序测量三轮，改动前 **8302.6 / 7048.6 / 6529.7ms**，改动后 **96.6 / 89.8 / 63.5ms**，每轮输出完整深度相等。记录 `snapshot-performance-linux.json` 和 `linux-snapshot-performance.log`；旧实现从修复前的源码归档取出，未使用估算基线。此结果仅为该本机夹具的同步裁剪耗时，不是 Agent 推理或任意远程会话的性能承诺。

## 已完成回归与后续验收

- Linux 完整 Rust：**464 通过、28 显式忽略、0 失败**，文档测试通过。默认 ARM64 编译，没有全局 FP16 或 native CPU 参数；日志 `linux-native-rust-regression-final.log`。
- 修复后 Linux 桌面完整 **200 项通过**，日志 `linux-desktop-tests-snapshot-fix.log`。macOS 桌面同样 **200 项通过**、类型检查通过；日志 `linux-fixes-mac-desktop-tests.log`。
- macOS 完整 Rust **465 通过、29 显式忽略、0 失败**，日志 `linux-fixes-mac-rust-regression.log`。平台专项导致用例计数不同，没有将 macOS-only 项算作 Linux 原生通过。
- 本地实际加密中继与手机 Chrome 生产导出回归通过，覆盖配对、消息顺序/思考与工具分页、图片、文件变更、队列编辑/引导与团队暂停恢复。原生 Agent 及文件适配使用隔离夹具，范围见脚本；日志 `linux-fixes-mobile-regression.log`。

## 官方 Codex 原生安装与回收

四份共享原生验收脚本已改为记录真实系统/架构，CLI 矩阵的本机报告端口明确绕过代理。`verify-cli-matrix-native.mjs` 在 Linux 实际 WebKit/IPC 中安装官方 `@openai/codex` **0.167.0**，冷安装 39.815 秒、同版本更新 4.560 秒；检测、幂等重放及移除通过。安装前后隔离用户的配置/Shell 文件摘要一致。

只修改测试实例的退役时间模拟七天，实际等待三次 70 秒后台周期，确认真实交互 PTY 保护旧代、当前代始终保留、终端退出后旧代回收、卸载代随后回收。结果 `linux-generation-retention-native-result.json`，`2026-11-08T18:55:23.674Z`，日志 `linux-generation-retention-native-retry.log`。已实际查看 Linux 安装窗口截图 `work/deploy/screenshots/linux-cli-matrix.png`。这不是所有 16 个 Agent/所有安装方式的 Linux 通过证据，也没有实际等待七天。

Windows x64 交叉检查在此修复后通过，仍有既有 37 条未启用路径警告，日志 `linux-fixes-windows-check.log`；只属于编译检查。

## 检查点联合恢复

`verify-restore-coordinator-native.mjs` 已在 Linux 实际 WebKit、生产 App/store、公开原生 IPC、SQLite、Git 与持久 stdio CLI 夹具中通过。覆盖确认 UI、文件/原始暂存区恢复、未跟踪文件与原历史保留、精确原生分支发布、恢复不触发额外模型轮次、旧上下文失效、工作区保护释放、幂等重试与后续编辑保护。进一步实际 SIGKILL 并重启客户端，在源会话删除后从独立救援入口完成补偿，同时验证保护期间真实 PTY 被拒绝。

结果 `linux-restore-coordinator-native-result.json`，时间 `2026-11-08T18:58:07.433Z`，日志 `linux-restore-coordinator-native-retry.log`。完整 App 构建首次因隔离源码副本缺少 `docs/plugin-api.md` 中止，补齐构建输入后重跑；初次日志保留，不算产品恢复失败或成功。该结果不替代真实订阅 Codex 的 Linux 上游分支兼容验收。

## 连接池与进程寿命

`verify-connection-pool-native.mjs` 在实际 Linux WebKit/原生 IPC、Git worktree、受控持久 CLI 中通过同会话复用、每轮事件分离、权限变化重建、错误/崩溃/取消移除和实际 122 秒空闲到期。空闲阶段的注入工具不能绕过单轮能力边界，原生上下文已注册；带归属记录的安装代在池中绑定真实子 PID，到期后子进程已退出、使用记录消失。结果 `linux-connection-pool-native-result.json`，时间 `2026-11-08T19:01:45.861Z`，日志 `linux-connection-pool-native.log`。

首轮 11 个 npm 安装方式的 Linux 原生矩阵中，全部 CLI 安装、更新、版本检测、幂等重放和移除均通过，但最后的用户配置摘要守卫失败，整批仍为失败。隔离 Linux 新用户的 `~/.claude.json` 被首次启动生成；没有忽略或放宽配置保持检查。原始结果 `linux-cli-npm-matrix-native-result.json` 和日志 `linux-cli-npm-matrix-native.log` 保留。

修复将安装校验目录策略放在类型化的 Agent 安装目录元数据中，Claude 和 Cursor 的所有安装方式共用该策略；不再把 Cursor 的校验目录策略绑定到压缩包实现。安装后的版本校验使用临时 `.version-probe`，激活前清理。默认 Claude/Codex 的检测同任务执行一样通过 `agent_storage` 准备 Lumo 独立目录，版本检查和登录状态检查均使用该目录；配置准备失败也保留“已安装”的事实并报告不可用原因。新增真实 Shell 子进程回归验证首次启动写入进入校验目录。macOS 三项校验专项通过，工作区类型检查通过。

第一次复验的 11 项操作仍通过，但配置摘要仍失败。新增的摘要证据确认变化仅为新建 `.claude.json`。进一步发现矩阵将所有 Agent 的协议都写成 `acp`，并没有使用生产 Claude 的 `claude` 配置，因此绕过了按协议选择的账号目录。现矩阵直接导入产品 `hub-defaults.ts` 的实际 Agent 定义，不维护另一份协议映射，并记录实际协议。原始复验 `linux-cli-npm-matrix-fixed-result.json` 和日志保留为失败。

使用真实 Agent 定义的最终 11 项矩阵已通过，仍显式清空 `SHELL` 验证 Linux 回退路径。覆盖 Codex 0.167.0、Claude 2.1.319、OpenCode 2.2.6、CodeBuddy 2.181.0、Gemini 0.67.0、Qwen 0.27.0、dsh 0.2.2-rc.1、OpenClaude 0.34.0、Pi ACP 0.0.34、Cline 3.0.74、Kimi 2.5.2 的安装、更新、版本检测、幂等重放与移除，用户配置/Shell 摘要一致。结果 `linux-cli-npm-matrix-final-result.json`，时间 `2026-11-08T19:28:38.120Z`，日志 `linux-cli-npm-matrix-final.log`，最终退出码 0。报告保存配置摘要前后值，不包含配置内容。其他安装策略、Windows 原生和真实订阅账号证据仍需补齐。macOS 修复后完整 Rust **466 通过、29 明确忽略、0 失败**，日志 `linux-probe-fix-mac-rust-regression.log`。

Linux 同批完整 Rust **465 通过、28 明确忽略、0 失败**，文档测试通过，日志 `linux-probe-fix-linux-rust-regression-serial.log`。最初双作业链接和 npm 冷安装同时占用 8GB VM，内核明确记录 OOM 杀死链接器；失败日志 `linux-probe-fix-linux-rust-regression.log` 保留。改为单作业后通过，未修改产品代码、内存上限或测试断言来掩盖失败。

## Cursor / Kiro 官方独立压缩包

Linux 共享 `vendor-archive` 原生矩阵也已通过，结果 `linux-cli-archive-native-result.json`、日志 `linux-cli-archive-native.log`，最终退出码 0。实际官方 Cursor **2026.11.05-86047df** 和 Kiro CLI **3.1.0** 的安装、更新、入口检测、幂等重放、移除及用户配置/Shell 守卫全部通过；状态检查明确使用隔离测试账号目录，不消耗宿主登录凭据。监测增加已知 Cursor 配置及 Claude/Codex 凭据文件，只保留摘要。Cursor 使用官方 HTTPS 版本化包，没有伪称厂商发布摘要；Kiro 继续验证官方清单的大小及 SHA-256。

至此 Linux 已有 **13/16 个内置 Agent** 至少一种实际安装闭环：11 个 npm 方式，加 Cursor/Kiro 官方独立包；OMP、ZCode、Hermes 及其他安装方式仍需补验，不将 macOS 的 16/16 结果套用到 Linux。本批代码 Windows x64 交叉检查也通过，保留既有 37 条未启用路径警告，日志 `linux-probe-fix-windows-check.log`，仍不是原生 Windows 执行证据。

## 本地应用交付

另已完成 Linux 群聊与右侧工作流的全生产 App 原生验收，实际 56 次角色调用，覆盖并行与依赖、复核返工、额度失败停止同伴、引导、目标/循环及 SIGKILL 恢复。结果 `linux-host-team-native-result.json`，时间 `2026-11-08T19:20:34.479Z`；完整范围见 [工作流验收](team-workflow-2026-11-08.md)。CLI 使用受控协议子进程，不是互联网模型回答正确性证据。

本批修改已构建 macOS ARM64 **0.1.16** 生产安装包和签名更新文件，日志 `linux-fixes-mac-arm64-build.log`。在确认四个会话均无执行中任务、宿主执行/队列表为空后，备份旧应用、会话 JSON 和 SQLite 数据库，替换 `/Applications/Lumo.app` 并实际启动；构建与安装程序 SHA256 一致。备份在 `work/local-install-backups/2026-11-08T19-05-06.833Z`，结果 `linux-fixes-local-install-result.json`。

电脑操作工具已读取新版真实窗口，确认原有会话和工作台、未重复引导页。点击工作流入口后的读取超时，未将这一步记为通过；宿主和 WebKit 的两秒进程采样主要在事件循环等待，没有观察到持续 CPU 执行或宿主锁阻塞，但这不是界面交互通过证据。当前的已安装 UI 记录只覆盖启动；右侧工作流的完整验收仍见独立受控/原生记录。Linux 安装/恢复/连接池测试与本地应用安装分开记录。

本批未更新服务器、公共下载源或 npm，尚无 Linux 全量通过结论或公共安装包发布声明。整体目标保持进行中。
