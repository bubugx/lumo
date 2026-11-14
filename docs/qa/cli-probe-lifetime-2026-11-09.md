# CLI 安装校验的进程寿命验收

## 安装步骤与元数据查询的统一监督（最新）

继续核查发现同一问题也存在于流式安装步骤：主安装器退出后只额外收集 500ms 日志，就会允许验证和激活；其派生进程此时可能还在写安装目录。现将步骤执行提取到 `cli_install/runner.rs`，先等两条管道结束再回收主进程，默认 30 分钟期限不变。取消、超时、日志持久化错误或管道读取错误均经过进程清理；最终输出保留，审核过的 WinGet 特殊退出码语义不变。

依赖版本和 Git 官方提交查询原先直接使用 `Command::output`，输出无大小上限，等待者消失或超时后的子进程也缺少统一监督；Homebrew 则在并发收集管道时提前回收主进程。三者现复用 `cli_process`，保留每类调用的环境、期限和独立的输出大小限制。等待者消失后监督任务仍负责完成或终止、回收子进程。错误文案也从特定的“模型查询”调整为公共 CLI 查询。

实际子进程用例证明：父安装器退出后，派生进程持有标准错误管道及 OS 文件锁、延迟写入安装文件，步骤返回前必须已经写完并释放锁。成功、允许的特殊退出码、失败退出码、超时及取消均覆盖；三组退出场景的最后一段日志全部保留。另验证两条查询管道各自大小上限，恰好达到上限成功，任一越界失败。

最终代码证据：

- 完整 Rust：macOS **475 通过 / 31 明确忽略 / 0 失败**，Linux **474 通过 / 30 明确忽略 / 0 失败**。日志 `installer-supervisor-{mac,linux}-regression.log`。新增忽略入口由父测试实际调用，不是未执行的功能验收。
- macOS 和 Linux 的实际 WebKit/原生 IPC：官方 npm Codex **0.167.0**、Pi ACP **0.0.34** 的安装、更新、检测、幂等重放和移除通过，用户配置摘要一致。报告 `installer-supervisor-{mac,linux}-native-result.json`。
- 同两个系统的官方 ZCode 源码 **a9fe401eede6e6e5e01be9048679c206fe6f02d9 / CLI 0.17.1**：真实构建、同提交更新、检测、幂等重放和移除通过，配置摘要一致。macOS 报告 `installer-supervisor-mac-source-retry-result.json`（`2026-11-08T21:16:15.409Z`），安装/更新约 176.885/148.037 秒；Linux 报告 `installer-supervisor-linux-source-native-result.json`（`2026-11-08T21:18:16.589Z`），约 233.205/215.307 秒。这些是源码完整构建耗时，不是 Agent 启动或推理延迟。
- Homebrew 生产组件和原生 IPC 回归通过：`homebrew-native-result.json` 时间 `2026-11-08T21:17:22.834Z`，日志 `installer-supervisor-homebrew-native.log`；使用受控 Homebrew 子进程，覆盖刷新、计划变化、失败保留、卸载及模型/额度/登录互斥，不将其称作再次官方包安装。
- Windows x64 测试程序交叉编译、链接通过，日志 `installer-supervisor-windows-test-build.log`；没有 Windows 原生执行证据。

失败记录没有覆盖：Linux 首批源码验收因测试 PATH 选中 pnpm 10.33.0，被官方最低 10.33.2 守卫拒绝，见 `installer-runner-linux-source-native-result.json`。最终改用此前准备的隔离 10.33.2，没有修改用户全局 pnpm。macOS 首批源码安装成功、更新前 GitHub 查询 30 秒超时，见 `installer-supervisor-mac-source-native-result.json`；旧入口和用户配置保留，最终通过现有显式本机代理复验。上游对 Node 24.14.0 的精确 engine 警告保留，实际 macOS 使用 Node 26.13.0、Linux 使用 24.22.2，不据此声称所有 Node 版本兼容。

本轮 macOS ARM64 0.1.16 生产构建及签名校验通过，记录 `installer-supervisor-build-result.json`；最新 zip SHA-256 为 `dc421cb27999ff567bc222629e5b5cd2d3e1dd1db168558c48f0c0c0496864f6`。仅暂存，未替换正在运行的用户应用，未更新公共源、npm 或服务器。下节记录是前一阶段的校验修复与包摘要。

## 修复

版本校验原先在读取标准输出时同时等待并回收主进程，随后才收集标准错误。若主进程已退出、派生进程仍持有标准错误管道，校验可能提前成功；之后再使用保存的启动 PID 清理也存在 PID 已被系统复用的风险。

`cli_install/probe.rs` 现先同时有界收集两条输出管道，再等待并回收版本进程。超时或取消时，尚未回收的进程仍提供有效的进程组身份；清理读取 `Child::id()`，不再向已经回收的启动 PID 发信号。ACP 仍只执行初始化握手，不创建会话或请求模型；完成后清理进程树。生产校验期限保持 20 秒。

新增 Unix 实际子进程用例：派生进程取得文件锁、写入就绪标记，仅继承标准错误，父版本进程退出。分别验证版本超时、用户取消和 ACP 初始化成功后，派生进程的锁在校验返回前已经释放。该用例同时防止把未启动的派生进程当作清理成功。

首轮测试使用 1 秒测试期限，在取消场景来不及启动派生进程，原始失败保留在 `probe-lifetime-unit.log`。仅调整测试期限和就绪等待后重跑，生产期限不变；`probe-lifetime-unit-retry.log` 为 4 项通过、1 项子进程入口忽略。该入口由上述父用例实际调用。

## 原生验证与回归

- macOS ARM64：实际 WebKit、原生 IPC、官方 npm Codex **0.167.0** 与 Pi ACP **0.0.34** 安装、更新、检测、幂等重放及移除通过，用户配置摘要一致。报告 `work/agent-install-research/probe-lifetime-official-native-result.json`，时间 `2026-11-08T20:46:39.365Z`。
- Ubuntu 24.04 ARM64：相同官方版本在实际 Linux WebKit/原生 IPC 通过上述闭环，用户配置摘要一致。报告 `probe-lifetime-linux-native-result.json`，时间 `2026-11-08T20:50:34.592Z`；Linux 子进程专项 4 项通过、1 项入口忽略。
- 完整 Rust：macOS **472 通过 / 30 明确忽略 / 0 失败**，Linux **471 通过 / 29 明确忽略 / 0 失败**，日志分别为 `probe-lifetime-rust-regression.log` 和 `probe-lifetime-linux-regression.log`。
- 桌面类型检查、完整 **201 项**测试通过，日志 `probe-lifetime-desktop-{check,tests}.log`。
- Windows x64：`cargo xwin check` 和 `cargo xwin test --no-run --lib` 均成功；后者实际生成并链接 `.exe` 测试程序，日志 `windows-test-build.log`。这不是 Windows 原生运行证据；Unix 锁用例不编译到 Windows。

安装矩阵脚本同时按当前系统/架构筛选方法，修正 Windows `.exe` 入口及路径分隔符；测试退出后先等待实际应用子进程退出，再删除独立测试目录，超时则保留目录。上述 macOS/Linux 官方矩阵已运行该版本脚本。

## 本地构建与发布边界

同批 macOS ARM64 **0.1.16** 生产包已构建、签名校验并暂存，日志 `probe-lifetime-mac-arm64-build.log`，安装包为 `work/artifacts/Lumo-0.1.16-mac-arm64.zip`，SHA-256 为 `6783e477b90ccca548d4fbbf969f7ad55dd2dad6de0423bf50fec2bccd7d2830`。

本轮 CUA 读取 `/Applications/Lumo.app` 超时，未据此宣称实际界面验收，也未替换正在运行的用户应用。当前已安装包仍为 `usage-refresh-local-install-result.json` 记录的构建，已包含右侧群聊工作流及此前额度/Homebrew 修复；本轮进程寿命修复只在新暂存包中。未更新公共下载源、npm 或服务器。
