# CLI 安装管理验收

本次补验（2026-11-09）：Claude Code 官方 Homebrew Cask 2.1.311 在独立空前缀的实际客户端安装于五分钟期限内未完成，验收器取消，不能计通过。任务日志保留取消及已完成修改可能保留的说明，用户配置指纹一致；单独连接官方 `downloads.claude.ai` 域名也超时。失败报告 `homebrew-claude-official-network-timeout-result.json`、对应 `-bootstrap.json`、日志 `homebrew-claude-official-native.log` 和 `homebrew-claude-vendor-head.log` 保留；此前 npm 方式的成功不覆盖这条备选方式。未为通过测试改源、跳过版本核验或接管用户安装。

最新补充：版本校验的两条输出管道完成前保留主进程身份，超时/取消/ACP 完成后的实际子进程释放已在 macOS/Linux 验证；官方 Codex/Pi 安装闭环及完整 Rust 回归通过。Windows 测试程序已交叉编译并链接，仍待原生运行。完整范围、报告与新暂存包状态见[进程寿命验收](cli-probe-lifetime-2026-11-09.md)。

## Homebrew 官方 Formula 与真实跨版本升级（2026-11-09）

先完成 OpenCode 官方 Formula 的实际安装、同版本更新检查、检测、幂等重放和卸载，结果 `homebrew-formula-official-native-result.json`（`2026-11-08T20:19:19.963Z`）。测试使用工作区独占的临时 Homebrew 前缀并保留官方构建沙箱；此前将前缀放到 OS 临时目录触发了 Homebrew 的 pcre2 沙箱自检拒绝，该失败单独保存在 `homebrew-formula-temporary-prefix-failure.{json,log}`，没有绕过沙箱或记作成功。

随后核查 Homebrew `2ed87166a21c29527db16218bc79a8a534faa4e8` 的 `utils/auto-update.sh`，确认关闭自动刷新后直接 `brew upgrade` 会继续使用自定义 tap 的旧元数据。现显式更新计划先执行 `brew update`，只有成功且目标包安装快照未变才升级选定包；刷新失败或包迁移保留旧回执并停止，确认文案及官网使用指南同步说明。

`scripts/verify-homebrew-official-native.mjs` 新增审核过的旧 tap 场景：只在自身临时前缀中，将真实 `anomalyco/homebrew-tap` 检出到官方提交 `71a2f8f9250e9213f953abea8dccad1a4aaa8e34`，不修改 Formula 或安装包内容。生产 macOS WebKit/原生 IPC 从该旧目录安装 **OpenCode 2.2.5**，通过产品刷新与升级取得 **2.2.6**，再验证实际检测、持久回执幂等重放及卸载。结果 `work/agent-install-research/homebrew-upstream-upgrade-native-result.json`，时间 `2026-11-08T20:30:17.327Z`，终端退出 0。安装约 43.24 秒，刷新及跨版本更新约 53.19 秒，仅为本机网络与缓存证据，不是速度承诺。

结束后选定包已移除；依赖 pcre2/ripgrep 按产品策略保留，再由测试清理整个自身临时前缀。用户配置指纹一致。引导及清理证据在对应 `-bootstrap.json` 中。受控原生回归 `homebrew-native-result.json`（`2026-11-08T20:27:37.854Z`）另覆盖刷新失败、刷新后包状态变化、卸载失败保留、已有安装保护和安装/查询/登录并发许可；4 项 Homebrew Rust 测试通过。这里的成功不扩展为 Windows WinGet 真机或真实订阅账号验收。

本记录是 CLI 安装阶段的实现与真实运行证据，不代表整体 P1–P3、跨平台验收或正式发布完成。最新整体范围以 [实施跟踪](p1-p3-status-2026-11-08.md) 为准。

## 2026-11-09 Linux 16/16 与 WinGet 归属补齐

Linux 官方 OMP 独立二进制 **18.18.2** 完成安装、更新、检测、幂等重放、移除及配置守卫，结果 `work/agent-install-research/linux-cli-omp-native-result.json`。Hermes 稳定源码 **2bd378ed** 也完成相同闭环，安装约 119.170 秒、同提交更新约 9.232 秒，见 `linux-cli-source-native-result.json` 的 Hermes 单项。该组合批次的 ZCode 更新因官方 Node 构建脚本未使用已配置的 HTTPS 代理而失败，组合结果保持失败；没有将其改写为全批通过。

修复在 ZCode 源码构建进程内按已配置代理启用 Node 原生代理支持，保留用户显式 `NODE_USE_ENV_PROXY` 选择，没有改全局配置或关闭 TLS。Node/pnpm/Git 的其他流程不被替换。随后独立 `linux-cli-zcode-native-result.json` 已通过官方源码 **a9fe401e**、CLI **0.17.1** 的安装、更新、检测、幂等重放、移除及配置守卫。验收实际 Node **24.22.2** / pnpm **10.33.2**；上游推荐 Node 24.14.0，存在 engine 警告，不代表已验证所有运行时版本。

Linux 现有 **16/16 个内置 Agent** 至少一种官方安装方式的真实 WebKit/原生 IPC 闭环。聚合证据 `linux-cli-official-coverage-result.json` 逐项引用源报告，并保留失败组合批次的说明；11 个 npm、Cursor/Kiro 独立包、OMP 二进制、Hermes/ZCode 源码的成功范围没有被扩大为所有备选安装方式或模型订阅权限。

WinGet 新增独立包归属策略，按官方便携包注册表合同核对包标识、来源、范围、版本、安装日期、路径和实际文件 SHA-256。仅 Lumo 新装且记录未变的用户包可在应用内卸载；已有安装、机器级或多个实例、缺少归属的旧记录、外部改动不被接管。取消或失败不宣称系统修改可原子回滚。安装防止隐式升级；更新无新版本使用官方退出码识别，再验证实际包入口。设计见 [系统包策略](../cli-package-manager-design-2026-11-09.md)。

- 4 项 Rust 专项包含实际受控 PowerShell 查询与 WinGet 卸载子进程，验证执行前变化拒绝、命令参数、失败/无效卸载保留及成功移除。
- `scripts/verify-cli-inventory-ui.mjs` 的 Chrome 生产组件验收通过，覆盖 WinGet 归属包卸载、已有包保护及原有 Homebrew、筛选、重试、深色窄布局。结果 `cli-inventory-ui-result.json`，日志 `winget-inventory-ui.log`，截图 `cli-winget-owned.png` 已实际查看。
- 官方 PowerShell **7.5.4 macOS ARM64** 解码官方 UTF-16 摘要文件后确认 SHA-256 一致，真实 Parser 语法检查通过，见 `winget-powershell-runtime.json`、`winget-powershell-syntax.log`。它不能替代 Windows Registry/WinGet 的实机验收。
- 最终 macOS 完整 Rust **471 通过 / 29 明确忽略 / 0 失败**，日志 `winget-mac-rust-regression-final.log`；Windows x64 `cargo xwin check` 通过，日志 `winget-windows-xwin-check-final.log`。首次直接 `cargo check --target` 因没有配置 Windows C 编译器而失败，改用项目已有 cargo-xwin 工具链，原失败日志保留。
- 工作区检查、测试及构建通过，桌面 **200 项**、服务端 **24 项**及 **1 项**Redis 环境跳过；日志 `winget-workspace-{check,tests,build}.log`。官网指南已同步 WinGet 管理边界，首次/再次加载、390px 指南和 WebGL 降级通过，日志 `winget-website-verification.log`。

Windows 真机、所有备选安装策略及真实订阅账号的正向额度仍未全部验收；本轮暂不据此宣称完整目标已交付或公共版本已发布。

## 2026-11-09 Linux npm 实际矩阵

实际 Ubuntu 24.04 ARM64、Linux WebKit 和原生 IPC 中，全部 **11 个 npm 安装方式**的安装、更新、版本检测、幂等重放和移除通过，用户配置/Shell 文件摘要一致，最终退出码 0。结果 `work/agent-install-research/linux-cli-npm-matrix-final-result.json`，时间 `2026-11-08T19:28:38.120Z`。明确清空 `SHELL` 验证 `/bin/sh` 回退；未复制宿主凭据或 node_modules，未向模型发起任务。

首轮操作均成功但 Claude 首次启动回写用户配置，最后守卫失败。修复把 Claude/Cursor 的校验目录策略上移到类型化 Agent 目录元数据，各安装方式共用；默认 Claude/Codex 的检测也使用任务执行的账号隔离策略。复验进一步发现测试把所有 Agent 错标为 ACP；矩阵现直接读取生产 Agent 定义，保留两份失败报告并重新从空配置验收通过，没有放宽摘要检查。后续 Cursor/Kiro 状态探测明确使用隔离测试账号目录，监测文件增加已知 Cursor、Codex 和 Claude 凭据路径，只记录摘要。完整故障、版本与日志见 [Linux 原生验收](linux-native-2026-11-09.md)。

修复后 macOS Rust **466 通过 / 29 忽略**，Linux Rust **465 通过 / 28 忽略**，均无失败。Linux 首轮链接曾因两个链接器加安装进程超过 8GB VM 内存被 OOM 终止；保留日志，单作业重跑通过，未改变测试断言。工作区检查通过。此处仅证明 npm 方式，不表示其他 Linux 策略、Windows 或所有原生任务均通过，也不表示本批已发布。

随后 Linux Cursor/Kiro 官方独立包同样通过安装、更新、检测、幂等重放、移除及配置守卫，实际版本分别为 **2026.11.05-86047df / 3.1.0**，结果 `linux-cli-archive-native-result.json`。Linux 目前取得至少一种闭环的内置 Agent 为 **13/16**；其余源代码/独立二进制策略仍待补验。Windows x64 对本批代码交叉检查通过，仍有既有 37 条未启用路径警告，不能当作原生安装验收。

## 安装边界

受版本控制的 `cli-installers.json` 覆盖 16 个内置 Agent，支持 npm、Bun、官方脚本、官方独立压缩包、Homebrew、WinGet 和官方源码构建。渲染层仅提交目录内 Agent/安装方式 ID、平台和已审核摘要；不能指定任意命令、下载地址或包名。原生准备阶段核对当前系统/架构、前置程序和最低版本，绑定脚本 SHA-256、npm 包版本、压缩包元数据或源码提交及前一安装记录。执行前重新准备并核对摘要。

共享 `installations` 负责目标互斥、幂等回执、持久进度、有界日志、取消和中断恢复。具体执行策略以 `Kind` 的枚举分派隔离；官方脚本内容检查和独立目录参数策略在 `cli_install/vendor.rs`。插件和 CLI 共享生命周期，不共享沙箱授权。官方脚本哈希确认不代表对其下载的每项依赖作内容签名或沙箱隔离。

安装入口验证必须来自本次管理目录，不能把 PATH 中既有同名程序当作新安装成功。隔离版本采用 staging、实际运行校验和目录切换；普通 CLI 校验非空的 `--version` 输出，Pi ACP 则只执行初始化握手读取协议与适配器版本，不创建会话或调用模型；失败保留原入口。卸载移除管理入口，保留账号及旧代文件，避免破坏已经启动的子进程；当前不宣称已实现旧代磁盘回收。Homebrew 仅在新安装时取得完整归属回执，且执行前核对实际前缀、全部版本和安装时间一致后可由 Lumo 委托卸载；用户原有包及无归属旧记录不会被接管。其他外部官方安装器和系统包管理器维护的版本仍提供官方文档入口。

## 本批修复

- 官方脚本下载即使返回 HTTP 200，也会拒绝空内容、HTML/JSON 错误响应、二进制和非预期 Shell 内容。地区限制网页明确显示原因，不交给 Bash 执行。PowerShell 的块注释与普通注释允许保留；此检查不等于脚本安全证明。
- Windows PowerShell 使用非交互 `$PSVersionTable` 检查，替代不适用的 `--version`；这是参数回归证据，尚非 Windows 实机验收。
- Kimi 官方脚本采用厂商的 `KIMI_INSTALL_DIR`、`KIMI_CODE_HOME` 和 `KIMI_NO_MODIFY_PATH` 参数安装到独立代目录，支持相同的更新、取消、检测及移除。未替换 HOME/USERPROFILE，也不修改用户 PATH。该策略只用于已经核查可独立重定位的脚本，不强行套用于其他工具。
- 安装记录额外校验方式 ID、规范 UUID、二进制名和入口，损坏记录不能改变管理路径语义。
- 目录支持按系统细化架构限制。Kiro 官方 Windows 脚本当前固定下载 x64 MSI，不再将它列为 ARM64 原生安装方式；macOS/Linux 的 ARM64 保留。

## 已取得的真实证据

`node scripts/verify-vendor-installation-native.mjs` 在独立 Tauri 应用标识、真实 macOS WebKit 和原生 IPC 中，直接执行官方 Kimi 脚本与实际下载，安装版本 **2.5.2**。取消、安装、原子更新、幂等回执、新代入口检测及界面移除通过；安装前后对既有 Kimi 入口、region 文件和 Shell 配置作内容/链接/模式比较，未发生变化。测试实例结束后删除，不替换用户安装的应用。

- 结果：`work/agent-install-research/vendor-installation-native-result.json`
- 时间：`2026-11-08T11:42:54.896Z`
- 日志：`work/agent-install-research/vendor-installation-native.log`

本批 npm/插件原生回归最终于 `2026-11-08T11:49:25.418Z` 通过，见 `installer-audit-npm-native-retry.log`。之后新增插件更新弹窗，再通过真实桌面和 npm 安装回归，见 [弹窗验收](marketplace-dialog-2026-11-08.md)。完整 Rust **425 通过、26 项显式忽略、0 失败**，工作区检查、桌面 195 项测试、服务端 24 项测试（另 1 项 Redis 环境用例跳过）与构建通过。

网络异常也保留了实际证据：首轮 npm 原生测试在 120 秒等待上限内未完成冷下载，被测试主动取消；`installer-audit-npm-timeout-result.json` 保留当时状态。后续独立空缓存 npm 请求及 curl 请求均出现 registry 连接超时；空缓存诊断在 300 秒终止，`installer-audit-npm-cold-result.json` 的 `code=null` 不是安装成功。已有缓存的实际原生重试通过，但不能据此宣称任意网络下冷下载均通过。未修改生产网络校验、npm 源或版本确认机制来掩盖该结果。

## 尚未覆盖

- Windows/Linux 实际原生安装；不能用 macOS 单元测试冒充这些环境。
- Homebrew、WinGet、源码构建及其他厂商脚本的完整真实安装/更新/取消/移除路径；OMP 的 Bun 和官方独立二进制已补齐，见下文。当前机器没有 Homebrew/WinGet，不为了验收静默接管用户全局环境；Bun 仅在工作区 QA 运行时内准备，没有全局安装。
- 所有 16 个工具的真实登录、订阅权限与上游推理；安装后实际可运行不等于已登录或有模型额度。

## 后续安装入口与列表验收

Qwen 官方独立二进制 **0.27.0** 已于 `2026-11-08T12:04:50.776Z` 在隔离应用完成取消、真实下载、安装、更新、幂等检测及移除，结果 `qwen-vendor-installation-native-result.json`。官方包装脚本会嵌入绝对路径，因此使用不重命名的唯一代目录；验证成功后提交 `current.json` 切换入口。Windows 不套用该 macOS/Linux 专属参数，保留原方法 ID 与外部安装行为。验证用户既有入口、配置和 Shell 文件未变。

新命令 `cli_install_inventory` 只解析当前平台的实际可执行入口与管理记录，不执行版本、登录或模型探测。可安装列表排除托管和外部已安装 CLI，包含已安装但未登录的工具；已安装列表分别提供管理更新/移除与外部路径/官方说明。刷新可发现刚在终端安装的 CLI，不能用过期探测状态挡住已经移除的工具。

- Chrome 生产组件、受控入口清单验证于 `2026-11-08T12:10:40.886Z` 通过，结果 `cli-inventory-ui-result.json`。
- 实际 macOS WebKit / 原生 IPC / npm 下载于 `2026-11-08T12:11:16.864Z` 通过，结果 `installation-native-result.json`，日志 `cli-inventory-installation-native.log`。验证真实管理安装、更新、移除后，用户外部 Codex 仍不会重新出现在可安装列表。
- 后续工作流批次的完整 Rust 回归 **427 通过、26 项显式忽略、0 失败**，包含安装目录及记录回归，见 `team-workflow-rust-regression.log`。

## 实际 npm 矩阵与探测修正

首轮 `scripts/verify-cli-matrix-native.mjs` 于 `2026-11-08T13:00:24.922Z` 结束，使用隔离 macOS WebKit / 原生 IPC / 官方 npm 实际下载。CodeBuddy **2.181.0**、Gemini **0.67.0**、Qwen **0.27.0**、OpenClaude **0.34.0**、Kimi **2.5.2** 的安装、原子更新、幂等回执、入口检测和移除通过；用户 Shell 和已有 CLI 配置内容/链接/权限未变。保留原始报告 `cli-matrix-before-fixes-result.json` 和首轮日志 `cli-matrix-native.log`。

首轮不能算全部通过：Claude 遇到 npm 旧缓存拒绝已在官方发布的确切版本；OpenCode、dsh、Cline 在测试主动设置的 300 秒下载等待上限内没有完成。Pi 的旧探测得到空版本却成功退出，首轮报告中的这一项不能视为有效运行证据。对应失败日志保存在 `cli-matrix-{claude,opencode,dsh,cline}-failure.json`。

据此修正了三个实现点：npm 先用 `npm view --prefer-online` 刷新审核过的直接包元数据，再以正常缓存策略安装，避免对整个安装使用 `prefer-online` 而绕过按完整性寻址的 tarball 缓存；Pi 改用有界、可取消的 ACP 初始化握手，重新检测共用同一探测，并清理探测进程树；现代 npm 的 `allowScripts` 和 Bun 的 `trustedDependencies` 写入独立安装 manifest，其中 npm 的许可绑定确切版本，Bun 按已审核的包名批准，直接依赖本身固定到本次版本；不改变全局配置或批准全部依赖。普通版本探测不再接受空输出。

探测 2 项专项、目录 5 项专项和工作区检查/测试/构建通过。最终完整 Rust 回归 **429 通过、26 项显式忽略、0 失败**，日志 `cli-probe-rust-final.log`；桌面仍为 **199 项**通过，工作区日志 `cli-probe-workspace-{check,tests,build}.log`。中间修复重跑结果 `cli-matrix-fixed-result.json` 保留 Claude 冷下载超时和其余 4 项通过的原始记录；未将该中间报告改成全通过。最终统一结果如下。

### 最终统一验收

最终代码于 `2026-11-08T13:37:16.006Z` 在真实 macOS WebKit / 原生 IPC 中通过目录内全部 **11 个 npm 安装方式**。每项覆盖独立安装、原子更新、幂等回执、实际版本检测与移除；既有 Shell 和 CLI 配置内容、链接及权限未变。结果 `work/agent-install-research/cli-matrix-final-result.json`，日志 `cli-matrix-final.log`。

这轮使用已有 npm 缓存，包括从官方 npm 续传完成并通过官方 SHA-512 校验的 Claude 原生包（146,936,950 字节，校验记录 `claude-native-download-result.json`）。它证明最终安装流程可复用完整包并闭环，不将其当作网络慢时的冷下载通过，也不把下表安装时间当作 Agent 首条回复延迟。首次未完成的冷下载仍保留在前述报告中。

| Agent | 实际检测版本 | 安装 / 更新（秒） |
| --- | --- | --- |
| Codex | codex-cli 0.167.0 | 7.68 / 6.39 |
| Claude Code | 2.1.319 (Claude Code) | 10.46 / 6.17 |
| OpenCode | opencode v2.2.6 | 8.61 / 6.79 |
| CodeBuddy | 2.181.0 | 9.94 / 4.16 |
| Gemini CLI | 0.67.0 | 16.70 / 4.29 |
| Qwen Code | 0.27.0 | 8.75 / 5.11 |
| DeepSeek Harness | 0.2.2-rc.1 | 73.87 / 42.27 |
| OpenClaude | 0.34.0 (OpenClaude) | 8.72 / 2.63 |
| Pi ACP | 0.0.34 | 12.69 / 5.71 |
| Cline | 3.0.74 | 26.68 / 9.06 |
| Kimi Code | 2.5.2 | 11.81 / 4.63 |

Pi 的安装及重新检测均取得真实 ACP 版本 **0.0.34**。OpenCode 的实际隔离 manifest 中，审核许可按 `@opencode/cli@2.2.6` 固定，额外校验见 `cli-script-approval-result.json`。最终统一用例未创建模型任务，未把安装成功解释为已有登录或订阅额度。

其余安装方式与 Windows/Linux 真实环境仍逐项记录；没有将 11 个 npm 方式的通过扩大到全部 16 个 Agent 和所有平台。

## OMP 两种实际安装方式与官方脚本备用传输

`scripts/verify-cli-matrix-native.mjs` 支持按目录中的安装策略选择，OMP Bun 方式使用工作区 `.tools/qa-cli-runtime` 内的官方 Bun **1.4.4**。`omp-bun-native-result.json` 于 `2026-11-08T13:53:45.801Z` 通过：实际 OMP **18.18.1** 的安装、原子更新、幂等回执、重新检测及移除；既有 Shell、npm、Bun、OMP/Pi 配置未变。安装约 353.68 秒，更新约 2.74 秒；这是本机冷依赖与缓存更新的数据，不是任意网络保证。

核查官方脚本确认 OMP 支持 `PI_INSTALL_DIR` 与 `--binary`，独立二进制模式不修改 Shell 配置，macOS/Linux 因而接入托管代目录。Windows 没有套用未经验证的参数，保持外部官方方式。脚本使用厂商构建服务提供的二进制和 SHA-256 校验，Lumo 在实际版本探测通过后才切换入口。

本机 `omp.sh` 与 GitHub raw 下载曾连接失败，但 GitHub API 可访问。目录现在可以指定同一官方仓库脚本的备用入口；仅对 `raw.githubusercontent.com` 的确切仓库/引用/文件路径映射 GitHub contents API，不接受响应提供的任意下载链接。API 响应必须是有限大小的文件、合法 base64、大小与 Git blob 摘要匹配，并再次通过脚本内容检查。Git blob 摘要验证传输内容一致性，不把它描述为发布者签名；安装确认仍绑定最终脚本 SHA-256。

`scripts/verify-vendor-installation-native.mjs` 于 `2026-11-08T14:01:53.130Z` 取得真实官方独立二进制 **18.18.1**：取消、下载、安装、原子更新、幂等回执、托管入口检测和实际界面移除通过，既有配置与入口未变。结果 `omp-vendor-installation-native-result.json`，日志 `omp-vendor-installation-native.log`。官方备用传输、响应完整性和前缀隔离共 5 项专项通过，日志 `vendor-fallback-tests.log`。

这一阶段已取得实际安装闭环的 Agent 为 **12/16**；随后 ZCode 源码矩阵也通过，最终增至 **13/16**，见下文。Cursor、Kiro、Hermes 尚未取得实际脚本安装闭环；这些结果也不代表 Homebrew/WinGet 或跨平台验收完成。

加入备用传输和 OMP 前缀策略后的完整回归：Rust **431 通过、26 项显式忽略、0 失败**，日志 `vendor-fallback-rust-regression.log`；工作区检查、测试、构建均通过，日志 `vendor-fallback-workspace-{check,tests,build}.log`，其中桌面 **199 项**通过。未因网络路径增加而放宽官方地址、脚本内容或激活入口的校验。

源码安装验收还发现：在项目目录中执行 `pnpm --version` 会受该项目 `packageManager` 影响，把实际已安装的较新版本误判为版本过低。依赖版本探测现移到系统临时目录，实际安装/构建仍在独立代目录中运行。`LUMO_QA_SOURCE_PREFLIGHT=1 node scripts/verify-installation-native.mjs` 于 `2026-11-08T14:16:32.707Z` 在带旧 pnpm 声明的实际工作区启动隔离客户端，通过真实 pnpm 的源码前置检查、确切官方提交绑定，并回归插件下载弹窗/取消/幂等审核及 Codex 的真实安装、更新、移除和已安装列表过滤，见 `installation-native-result.json`、`vendor-fallback-installation-native.log`。该修正后完整 Rust 仍为 431 通过、26 项忽略、0 失败。

## ZCode 源码构建

首次原生源码矩阵成功构建并运行官方提交 `a9fe401eede6e6e5e01be9048679c206fe6f02d9`，CLI 实际返回 **0.17.1**（与仓库桌面版本 3.17.2 分开记录），安装约 565.58 秒。但更新前 `git ls-remote` 读取官方版本时超过 30 秒，因此整轮报告保持失败，不能计作完整更新闭环。失败原文保存在 `zcode-source-before-retry-result.json`，日志 `zcode-source-native.log`，用户配置快照仍一致。随后独立 Git 默认传输及 HTTP/1.1 均能取得同一提交；没有改写官方版本或跳过更新前确认来掩盖超时。

最终实际重跑于 `2026-11-08T14:23:29.894Z` 通过，结果 `zcode-source-native-result.json`，日志 `zcode-source-native-retry.log`。隔离 macOS WebKit / 原生 IPC 使用官方 Git 仓库、确切源码提交和官方 pnpm 构建命令，取得 CLI **0.17.1** 的安装、原子更新、幂等回执、托管入口重新检测和移除；用户配置快照一致。安装约 **156.33 秒**，更新约 **168.79 秒**，使用已下载的依赖缓存，保留前述冷构建与网络超时证据。测试中的 Node 为 **26.13.0**、pnpm **10.33.2**，上游对其推荐 Node 24.14.0 打印了 engine 警告；此次成功不等同于验证了所有 Node 版本及 CLI 的所有工具。

ZCode 这一阶段结束时，macOS 取得实际安装闭环的 Agent 为 **13/16**：全部 11 个 npm 方式，加 OMP 的 Bun/独立二进制和 ZCode 源码方式。Kimi、Qwen 的独立二进制另有前述实测。随后补齐 Cursor 独立压缩包，见下文；Windows/Linux、Homebrew/WinGet 仍明确未完整实测。没有因为重跑成功就把前一份网络失败报告改为通过。

## Cursor / Kiro 官方独立压缩包

[架构设计](../cli-archive-design-2026-11-08.md) 增加共享 `vendor-archive` 策略：厂商解析器只规范元数据，下载、取消、摘要检查、安全解压、相对入口、实际探测与原子激活复用共享生命周期。Cursor 固定用户路径的官方脚本和 Kiro 会安装/启动桌面应用的默认脚本保持独立方式，未修改脚本或替换 HOME 来冒充隔离安装。

Cursor 只接受官方脚本的确切平台 URL 模板，绑定元数据 SHA-256；上游没有独立压缩包摘要时明确提示校验边界，记录实际下载摘要，不把它称作厂商签名。Kiro 必须取得官方 JSON 清单的 SHA-256 和大小，macOS 采用通用独立包，Linux 匹配架构并采用 musl 包。仅有厂商摘要的包才进入缓存，复用前重新校验。解压拒绝路径穿越、链接、重复项与特殊文件，并限制数量、展开大小、gzip 尾部和取消响应。

Cursor 首次实际下载/更新后，测试把 Agent ID 当作二进制名称而使最终检测失败，保留 `cursor-archive-before-verifier-fix-result.json`。第二轮发现 Cursor 状态检查会回写用户 `~/.cursor/cli-config.json`，保留 `cursor-archive-config-side-effect-result.json`，整轮不计通过；没有原文件副本，未猜测并覆盖原配置。安装版本探测现使用官方 `CURSOR_CONFIG_DIR` 临时目录，验收应用的状态检查使用隔离配置，重新完成全流程。

最终 Cursor 于 `2026-11-08T14:54:30.414Z` 通过，结果 `cursor-vendor-installation-native-result.json`、日志 `cursor-vendor-installation-native-final.log`。真实 macOS WebKit / 原生 IPC 安装官方 **2026.11.05-86047df**，覆盖取消、下载、安装、原子更新、幂等回执、托管入口检测及界面移除；这一轮前后的用户入口、配置和 Shell 快照一致。macOS 闭环覆盖因此达到 **14/16**，Kiro、Hermes 继续验收，不能据此声称全平台安装均已通过。

Kiro 随后于 `2026-11-08T15:00:55.316Z` 通过相同原生闭环，结果 `kiro-vendor-installation-native-result.json`、日志 `kiro-vendor-installation-native.log`。真实安装官方 **3.1.0**，压缩包 **263,812,836 字节**，SHA-256 与厂商清单一致；取消不激活、安装、原子更新、幂等回执、托管入口检测和界面移除均通过，监测的用户配置/入口及 Shell 文件保持一致。实际程序已验证支持 `KIRO_HOME` / `KIRO_DATA_DIR`，验收状态检查在独立目录返回“未登录”，不使用用户账号；这不等于模型任务或订阅权限通过。macOS 闭环覆盖现在为 **15/16**，Hermes 仍需补齐；其他系统及系统包管理器的证据边界不变。

压缩包 5 项专项通过；最新完整 Rust 为 **436 通过、26 项显式忽略、0 失败**，日志 `official-archive-rust-regression-final.log`。工作区检查、测试和构建通过，日志 `official-archive-workspace-{check,tests,build}.log`，桌面 **199 项**通过。此处没有替换用户应用或进行正式发布。

## Hermes 源码配方（完整原生验收仍在进行）

[源码架构](../cli-source-design-2026-11-08.md) 将原 pnpm 源码执行提取为共享策略，增加固定官方仓库的 Hermes 配方。官方稳定发布 **v0.23.0** 解析到提交 `2bd378ed1b8d6bf2192cb26e0a55ff3091e6bd19`。通过官方依赖阶段与启动器生成接口创建 CLI，源码代目录保持稳定路径，账号与依赖状态在独立 profile 跨版本保留；不运行会发布用户启动入口和改写 Shell 的 products 阶段。首次隔离配置关闭 PATH 发布，既有配置不覆盖。

网络与验收问题分别保留，没有将部分成功计作完整通过：

- `hermes-source-before-ref-api-result.json`：首次 `git ls-remote` 读取标签超时，未开始安装。现用官方 API 有界解引用标签，源码检出仍绑定该确切提交。
- `hermes-source-before-bootstrap-download-result.json`：官方 uv 引导在 GitHub 持续等待，测试主动终止该隔离安装器进程组。镜像实际 14,365,303 字节与官方 SHA-256 一致，下载/校验记录和包保留于研究目录；共享下载策略现接入有界主源及按官方摘要寻址的镜像。
- `hermes-source-metadata-transient-result.json`：后续准备遇到临时官方元数据请求错误，未算安装通过；共享元数据传输只对临时失败增加一次重试。
- `hermes-source-install-ok-update-fetch-failed-result.json`：实际官方冷安装已成功，但更新源码 fetch 退出 128，整轮失败。该版测试只取到任务摘要，未保留详细日志，随后已修正验收报告采集。
- `hermes-source-connectivity-failed-result.json`：安装和实际 `hermes acp` 初始化通过；更新的两次 Git 传输均连接 GitHub 443 超时。独立配置标记与监测的用户配置保持不变，详细日志和 ACP 回执保留。隔离测试数据目录 `~/.lumo/instances/studio.lumo.qa.vendor-installation-1794152566150` 为该次失败保留，未覆盖用户应用。源码引擎随后增加同提交的本地 Git 对象复用，测试进一步检查旧源码目录的未提交 README 修改不会进入新代。

重跑使用 `scripts/verify-vendor-installation-native.mjs`，包括真实安装/更新、取消不激活、配置保留、实际 ACP 初始化（不创建模型会话）、入口重新检测、幂等回执和界面移除。最终结果仍需确认；在此之前闭环计数保持 **15/16**，不将首次安装成功解释为 Hermes 全流程已完成。

新的引导包平台/版本/官方域名和摘要约束、配置不覆盖、事实路径/实际符号链接越界拒绝、网络备用源及完整性失败不重试均有专项。最近完整 Rust **441 通过、26 项显式忽略、0 失败**，日志 `hermes-final-rust-regression.log`；之后增加的源码对象复用正随原生重跑验收。工作区检查、测试和构建通过，见 `hermes-source-workspace-{check,tests,build}.log`，桌面 **199 项**。官网补齐支持的 Agent 名单与安装管理说明，本地站点构建和首次/再次加载回归通过；没有进行部署。

## 2026-11-09 Hermes 完整闭环及元数据读取

本节取代上一阶段“完整原生验收仍在进行”的状态，保留前面的失败证据。

`hermes-retained-update-direct-result.json` 于 `2026-11-08T16:20:39.065Z` 通过：从此前实际安装成功的隔离实例验证取消不改变当前入口、同提交 Git 对象复用、重新检出不带入旧目录的未提交修改、独立配置保留、原子更新、两代真实 ACP 初始化、幂等回执、重新检测和界面卸载。该项明确标记 `retained-install-update`，不将其当作新冷安装。

随后新的空白实例于 `2026-11-08T16:31:53.580Z` 通过完整冷安装/更新/卸载，见 `hermes-cold-network-current-result.json` 和 `hermes-cold-network-current.log`：官方 **v0.23.0**、提交 **2bd378ed1b8d6bf2192cb26e0a55ff3091e6bd19**，真实 macOS WebKit、生产安装管理组件及原生 IPC。取消、安装、原子更新、两次实际 ACP 初始化、配置保留、未提交源码修改排除、幂等回执、托管入口检测和界面移除全部通过，监测的用户配置/入口与 Shell 文件保持一致。空白的是本次 Agent 托管目录；官方包服务器及操作系统层缓存不宣称已清空，未创建模型会话或消费上游模型额度。

此时 macOS 至少一种真实安装闭环已覆盖 **16/16 个内置 Agent**；不表示所有 Homebrew/WinGet/脚本变体或其他系统均已实测。

网络条件单独记录：本机系统代理出口的 GitHub 匿名 API 额度耗尽，原生 HTTP 客户端收到带 `x-ratelimit-remaining: 0` 的 403；原生直连官方 API 可读取稳定发布。新的冷安装中，API 通过显式 `NO_PROXY` 直连，Git/依赖下载通过本机已有代理的显式进程环境运行，不修改系统代理或全局 Git 配置。完全直连的 Git 传输仍失败，其记录保留在 `hermes-cold-direct-current-result.json`；不能用此次成功覆盖该网络条件的失败。生产代码仍遵循用户代理，不自动切换出口。

共享 `cli_install/metadata.rs` 提供连接池、服务器声明范围内最多 60 秒的成功响应缓存、每 URL 并发合并和 32 项 × 256 KiB 存储上限；过期不回退、内容大小限制不放宽、403/429 不立即重试。错误明确资源及可用的恢复等待时间，不显示查询参数、凭据或响应正文。5 项专项覆盖并发只发一次、过期失败不复用、较小读取限额、响应年龄及禁止缓存头、容量、超大响应和 429 重试行为。显式联网的官方稳定元数据测试也在直连环境通过。

完整 Rust **446 通过、27 项显式忽略、0 失败**，含文档测试阶段，日志 `metadata-cache-rust-regression-final.log`。先前并行启动原生构建时，单测通过后文档测试发生依赖产物冲突，失败日志 `metadata-cache-rust-regression.log` 保留；已在无并行原生编译时串行完整重跑通过。新增的官方元数据联网测试属于显式忽略项，另行执行通过，日志 `hermes-metadata-direct-live.log`。工作区检查、测试、构建通过，见 `metadata-cache-workspace-{check,tests,build}.log`，桌面 **199 项**。官网指南补充 Hermes 安装成本与限额重试提示，桌面/390px 指南布局及首页首次/再次加载与 WebGL 降级均通过，见 `metadata-cache-website-verification.log`；截图已查看。没有替换用户应用或发布部署。

## 2026-11-09 Homebrew 归属与安装运行协调

新增 `cli_install/homebrew.rs` 系统包策略，按官方 Formula/Cask JSON 合同读取完整身份、前缀、全部安装版本与安装时间；预先存在的包、无回执旧记录和外部修改过的安装不会被接管。只有安装前不存在且安装后可核对的新包可以取得归属，更新须先匹配原回执。卸载前重新核对所有字段，失败或无效卸载保留回执；外部已移除时仅清理失效记录。Formula 保留旧 keg 后的卸载只在全部版本归属匹配时使用 `--force` 选中全部版本，Cask 不使用该参数；所有方式均不使用 `--zap` 或忽略依赖，不自动清理依赖。设计见 `../cli-package-manager-design-2026-11-09.md`。

安装任务登记和实际任务接纳共享短生命周期锁，长下载不占有该锁；操作期间同 Agent 的新任务、账号登录、模型及额度查询会拒绝接纳。移除及外部系统变更要求该 Agent 无活动任务。系统变更前及所有安装操作成功后使该 Agent 全部账号的空闲连接失效，活动旧连接结束后也不会回到新代池中。

- Rust 4 项 Homebrew 专项覆盖官方结构、归属、外部变化、真实受控子进程、失败和多版本卸载；新 Agent 级连接代次及安装生命周期检查也有回归断言。
- Chrome 生产安装管理组件通过，归属包可卸载，原有包只能更新及查看官方维护方式，保留已安装过滤、搜索、刷新、窄屏和深色覆盖。日志 `work/agent-install-research/homebrew-inventory-ui-current.log`。
- 隔离 macOS WebKit、实际 IPC 和生产组件通过受控 Homebrew 子进程闭环，包括计划变化、外部安装保护、无效卸载保留、幂等重放、多版本 Formula 和更新期间拒绝模型查询；结果 `homebrew-native-result.json`，日志 `homebrew-native-concurrency.log`，时间 `2026-11-08T17:17:21.722Z`。这是协议和客户端证据，不是官方 Formula 安装证据。
- 官方 Homebrew 固定提交 `2ed87166a21c29527db16218bc79a8a534faa4e8`，在临时前缀实际安装 Codex Cask **0.167.0**，安装约 40.318 秒，同版本更新检查约 1.524 秒，入口检测、幂等重放及移除通过。用户配置不变，结束后 Formula/Cask 清单均为空。结果 `homebrew-official-native-result.json`，日志 `homebrew-official-native-current.log`，时间 `2026-11-08T17:08:56.860Z`。没有安装全局 Homebrew、修改用户 shell 或执行模型任务；尚不代表不同上游版本之间的升级和官方 Formula 全矩阵。
- 最终串行完整 Rust **451 通过、27 项显式忽略、0 失败**，文档测试阶段通过；日志 `homebrew-rust-regression-final.log`。工作区检查、测试及构建通过，桌面 **199 项**，服务端 **24 项**及 **1 项**Redis 环境跳过，日志 `homebrew-workspace-{check,tests,build}.log`。官网首次/再次加载、指南桌面与 390px、WebGL 降级通过，日志 `homebrew-website-verification.log`。

以上新增 Homebrew 证据不覆盖 WinGet、Windows/Linux 原生系统、旧代磁盘回收或真实订阅账号额度；用户现有应用尚未替换，本批尚未发布部署。

最终再串行通过 `scripts/verify-connection-pool-native.mjs`，实际 macOS WebKit/IPC/CLI 协议子进程验证复用、权限变化、失败/崩溃/取消回收及实际 122 秒空闲到期，旧 PID 已退出；保留工作区和原生上下文登记。结果时间 `2026-11-08T17:25:29.681Z`，日志 `homebrew-connection-pool-native-final.log`。原生合同生成检查也通过，未改变前端命令签名。

## 最新协调回归与本地安装

模型/额度查询与登录进程寿命的使用许可、查询子进程超时回收和接纳拒绝后的界面重试已完成，见 `cli-use-coordination-2026-11-09.md`。最新完整 Rust 为 **454 通过、27 忽略、0 失败**；工作区检查/测试通过，桌面 **199 项**，服务端 **24 项**和 **1 项**环境跳过。该记录补充前述 451 项回归，保留历史证据。

当前 macOS ARM64 生产应用 **0.1.16** 已备份后实际安装到 `/Applications/Lumo.app` 并启动。CUA 核对现有会话保留、未重复引导、右侧群聊工作流和设置页切换；安装管理的可安装列表排除现有工具，已安装列表显示 Codex、Claude Code 和 Cursor。安装结果见 `work/agent-install-research/cli-use-local-install-result.json`。这是本地安装证据，公共更新源、站点和 npm 本轮尚未发布。

## 隔离版本回收补齐

后续已实现新隔离版本的归属、实际子进程寿命许可、退役七天保留和后台回收，见 [版本回收验收](cli-generation-retention-2026-11-09.md)。完整 Rust **462 通过、29 忽略、0 失败**；最后新增退役时间断言后，专项 **9 项**通过。实际 macOS 原生实例安装/更新官方 Codex **0.167.0** 后，通过生产 60 秒后台周期验证 PTY 占用保护、退出后的旧版回收、当前版保护与卸载后回收；用户配置/Shell 文件保持不变。实际空闲连接 122 秒到期和许可释放也通过。

此节补充前述“旧代磁盘回收尚未实现”的历史记录。原有无归属目录继续保留，不自动接管；外部/系统包、账号与项目文件不参加回收。本批回收代码尚未替换之前已经安装的本地 0.1.16 应用，也未正式发布。

## 2026-11-09 追加官方 Homebrew 备选方式实测

在不安装全局包管理器、不修改用户 shell 的临时 Homebrew 前缀中，实际 macOS WebKit/原生 IPC 完成以下官方包的安装、同版本更新、检测、回执重放、卸载与用户配置指纹守卫：

| 系统 | Agent / 版本 | 安装 / 更新耗时 | 机器报告 |
| --- | --- | --- | --- |
| macOS ARM64 | OMP 18.18.2 | 31.123 / 24.985 秒 | `homebrew-omp-proxy-native-result.json` |
| macOS ARM64 | Claude Code 2.1.311 | 30.654 / 25.867 秒 | `homebrew-claude-kiro-native-result.json` |
| macOS ARM64 | Kiro 3.1.0 | 32.869 / 5.277 秒 | 同上 |
| Ubuntu ARM64 | OpenCode 2.2.6 | 27.051 / 24.161 秒 | `linux-homebrew-opencode-native-result.json` |

报告及日志在 `work/agent-install-research/`。Ubuntu 使用真实 VM、WebKit 和原生 IPC。最初 Linux 临时前缀过长，Homebrew 自身沙箱套接字超过 108 字节限制；改用用户目录中带归属标记的短 QA 前缀后通过，没有关闭沙箱。原失败报告 `linux-homebrew-long-prefix-failure-result.json` 保留。

OMP 初次直连官方 Git 源失败，Claude 初次直连下载超时；后续仅使用本地标准 HTTP(S) 代理访问相同官方源通过。Qwen macOS Homebrew 在非标准隔离前缀和旧 CLT 环境进入 cmake/Node 源码工具链构建，达到 300 秒安装上限后取消，未算通过；其已有 npm/官方独立二进制证据不受影响。未为验收更新宿主 CLT、接管全局 Homebrew或放宽产品超时。剩余备选方式与 Windows/WinGet 原生矩阵仍按实际覆盖记录，不扩展成功范围。

同批 Kimi/Gemini macOS Homebrew 追加运行也在 300 秒限制后取消：隔离前缀和旧 CLT 导致引入 cmake、LLVM/Rust/Node 源码依赖链，未获得通过证据；用户配置指纹保持一致，临时前缀已清理。完整机器报告 `homebrew-kimi-gemini-native-result.json`，原始日志保留。没有把上游依赖下载或取消算成安装成功。
