# 桌面 Agent 检测与连接故障验证

历史验收记录。后续复验与当前使用边界见[对应指南或新记录](agent-connections-ui-2026-12-28.md)；下文保留当日观察结果。

环境：macOS ARM64。本机安装 Cline 0.0.52（内置 CLI 3.0.77）、Hermes Agent 1.1.1、Pi Roam 1.10.0、Kimi 3.2.35 和 Kimi Code 1.8.0。

## 复现与原因

- Cline 的 `initialize` 成功，`session/new` 返回 `-32000` / `Authentication required: Call authenticate before starting a session`。此版本 ACP 只自动恢复其 OAuth 供应商；桌面保存的 Gemini API Key 未被采用。指定普通 CLI 的 `--provider` 参数也未解决 ACP 认证。
- Hermes 首轮已经进入模型与工具执行。停止后下一轮的持久化事件含 `{"code":-32603,"data":{"details":"session_busy"},"message":"Internal error"}`。旧实现关闭 ACP viewer，没有通知共享 gateway 取消它拥有的任务。
- Hermes 注册的 `~/.local/bin/hermes` 链接走 CLI 优先分支，遗漏桌面运行时所需的 `HERMES_RUNTIME_DIR`。
- Pi Roam 分发自己的 `pi-roam` 服务，不能替代 `pi-acp`。Kimi/Kimi Code 桌面包没有可直接启动的 ACP CLI；进一步验证确认 Kimi 聊天版包含可独立运行的 Daimon 后台，现通过原生控制接口接入。

## 修复行为

- Cline 在子进程启动时读取供应商原生配置，仅向该子进程传递供应商、API Key 和保存的模型。显式环境变量优先；桌面端未记录最近使用的供应商时，采用唯一最近保存的配置，缺少可区分的时间时要求明确选择。借用的密钥进入现有输出脱敏，配置变化使空闲连接失效，不改写原始配置。
- ACP 停止发送 `session/cancel`，保留 prompt 响应通道并最多等待约三秒，再结束进程；取消通知写入也有一秒上限。兼容不响应取消的 CLI，保留进程终止兜底。Hermes 的 `session_busy` 转为明确的后台任务提示。
- Hermes 的桌面符号链接与直接扫描入口使用相同的工具环境。
- 检测页显示已发现的 Pi Roam/Kimi 产品与连接限制，提供 CLI 安装和手动配置入口。
- Cline 报告 `end_turn` 却没有正文或工具调用时，Lumo 显示异常提示，避免将空回答显示为成功。

## 真实程序验证

| 检查 | 结果 |
| --- | --- |
| 已登录 Hermes，经 Lumo 生产启动器和会话引擎执行，重启 Agent 进程后 `session/load` 续聊 | 两轮均返回 `LUMO_CONNECTION_OK` |
| 已登录 Hermes，经 Lumo 生产引擎停止首轮，再启动新进程立即 `session/load` 接续 | 首轮状态 `cancelled`，接续返回 `LUMO_CONNECTION_OK`，未出现 `session_busy` |
| 真实 Cline + 临时原生配置 + 本地确定性模型端点 | 9 项通过，含首次回答、供应商凭据路由和重启后的历史保留 |
| 真实 Hermes + 临时原生配置 + 本地确定性模型端点 | 8 项通过，含首次回答和重启后的历史保留 |
| 本机 Pi Roam 桌面包发现 | 初期只识别 GUI；后续增加独立 Pi Roam 原生适配，详见本文末节 |
| 本机 Kimi 聊天版发现 | 识别完整的原生后台并通过只读控制接口验证，标记可用桌面运行时 |
| 本机 Cline/Hermes 的生产探测与启动入口一致性 | 两者通过；Hermes 符号链接也保留桌面工具环境 |

真实 Hermes 验收是显式启用的测试：

```sh
LUMO_QA_DESKTOP_AGENT=hermes cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib installed_desktop_conversation_and_restart_use_the_production_launcher -- --ignored --nocapture
```

增加 `LUMO_QA_CANCEL_FIRST=1` 可验证停止首轮后重启并接续会话。测试只发送固定文本任务，使用临时工作目录，不批准工具调用。

本地模拟端点验收：

```sh
LUMO_DESKTOP_AGENT_EVAL_OUTPUT=/private/tmp/lumo-desktop-qa node scripts/verify-desktop-agent-runtimes.mjs cline hermes
```

修复了原验收脚本并行创建配置目录时的父目录竞态。Cline 的初始模型菜单会过滤不在内置目录的模型，因此模拟测试通过与 Lumo 相同的 ACP 模型 setter 选定模型；模型服务、凭据、配置和任务均隔离于真实账号。

## 回归与构建

- 桌面运行时单测 8 项、账号配置回归 6 项通过；依赖真实安装的测试单独显式启用。
- 会话引擎回归 56 项通过，14 项需要指定真实客户端/账号的测试保持默认忽略。其中本地模型适配服务监听端口的测试受沙箱限制，使用正常权限单独补验通过。
- 取消回归执行反向检查：临时禁用 `session/cancel`，测试因 owner 状态仍为 `busy` 而失败；恢复生产实现后通过。
- 前端全量测试 180 个文件、1519 项通过；Swift 相关测试使用临时模块缓存目录。
- 桌面 TypeScript 类型检查、生产前端构建、修改文件 ESLint/Prettier、独立 Rust 模块 Rustfmt 与 `git diff --check` 通过。构建保留原有大分块及混合导入提示。

## 真实账号边界

首次排查时，本机 Cline 保存的 Gemini 供应商已能创建 ACP 会话，但当时默认模型的真实请求返回 Gemini 免费层额度限制，供应商日志也记录了此错误。这个版本 Cline ACP 会将该错误映射为无正文的 `end_turn`，现由 Lumo 提示检查模型额度。真实 Gemini 成功回答尚未通过；本地模拟端点通过不等于真实供应商额度可用。

Pi Roam 现通过其原生本地服务接入，见本文末节。Kimi 聊天版复用自己的后台和账号，不与独立 Kimi Code CLI 的登录目录混用。

## Cline 新增 DeepSeek 后的同步回归

本机随后在 Cline 中保存了 DeepSeek，同时保留 Gemini；`providers.json` 未写入 `lastUsedProvider`。先前的单供应商回退在此情况下无法选择认证配置，Lumo 的实际会话创建再次返回 `Authentication required`。同时，已有模型缓存会继续显示旧的 Gemini 目录。

修复后，Lumo 分别用各 API Key 供应商的原生 ACP 目录构建模型菜单，并用 `cline/<provider>/<model>` 标识隔离同名模型。实际任务保留这个标识用于凭据选择，再向 ACP 传入原生模型名。显式指定供应商的自定义配置继续优先；OAuth 认证仍由 Cline 原生逻辑管理。重新检测会使模型缓存失效。旧会话仅保存了无供应商的模型名时要求重新选择，避免静默切换凭据。

已通过的验证：

- 使用本机真实 Cline 配置，通过 Lumo 模型发现流程同时读到 Gemini 和 DeepSeek，共 22 个模型条目。
- 选择 `cline/deepseek/deepseek-v4-flash`，通过 Lumo 生产启动器与会话引擎完成真实 DeepSeek 回答，重启进程后同一会话继续返回 `LUMO_CONNECTION_OK`。
- 原生回归覆盖 Gemini/DeepSeek 同名模型的目录隔离、对应密钥选择、输出脱敏、原始配置不变，以及旧模型标识的重新确认。
- 前端回归覆盖重新检测后清除旧 Gemini 缓存并重新读取 DeepSeek；禁用缓存失效时，该用例能准确失败，恢复后通过。
- 前端全量 180 个文件、1520 项测试通过；TypeScript 检查、生产前端构建、相关 ESLint/Prettier 与 Rust 模块格式检查通过。

真实 Cline/DeepSeek 验收命令：

```sh
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib installed_cline_discovers_deepseek_alongside_the_previous_provider -- --ignored --nocapture
LUMO_QA_DESKTOP_AGENT=cline LUMO_QA_NATIVE_MODEL=cline/deepseek/deepseek-v4-flash cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib installed_desktop_conversation_and_restart_use_the_production_launcher -- --ignored --nocapture
```

## Kimi 桌面安装在首次设置中漏显

本机 `~/Applications` 中安装了 Kimi 聊天桌面版 3.2.35 与 Kimi Code 1.8.0。后端能返回 `desktopBundle: true`，但没有可执行 ACP 入口时 `installed` 保持 `false`。管理页面已经显示这类安装，首次设置的 `DetectedAgents` 却仅保留 `installed: true`，导致 Kimi 在设置向导中消失；执行工具下拉菜单和连接提示也未区分这个状态。

修复后，首次设置保留已发现的桌面包，显示产品名称与「已找到桌面版 · 需要连接组件」，下拉菜单也标明桌面安装。连接提示采用后端检测说明，仍保持 `install` 状态；不会把缺少兼容运行时的桌面应用标记为可执行任务。

验证先复现原组件只渲染 Cline、过滤 Kimi 的失败，再确认修复后两个条目都显示，Kimi 可被选择以继续安装流程，且 `canStartLaunch` 仍为 `false`。相关设置与选择回归 16 项通过；前端全量 181 个文件、1521 项通过，TypeScript 检查、生产前端构建和本机桌面包发现验证通过。

初步检查确认的两个产品运行时边界：

- Kimi 聊天版包含 `resources/daimon-bundle`，其 CLI 提供自有 control/fd-rpc 与 prompt 模式，没有 `acp` 子命令。本机数据位于 `~/Library/Application Support/kimi-desktop/daimon-share`；没有将它视为 Kimi Code 的默认登录目录。
- 本机 Kimi Code 1.8.0 的桌面包包含自己的控制器，但没有安装独立 `kimi` 命令。官方 CLI 的 `kimi acp` 是现有兼容入口；不能仅凭桌面包存在就推断 CLI 已安装或账号可复用。
- 上述显示修复仅解决漏显；Kimi 聊天版的实际连接由下述原生桥接完成。

## Kimi 聊天桌面版原生接入

目标客户端为 https://www.kimi.com/ 的 Kimi 聊天版 3.2.35，路径为 `~/Applications/Kimi.app`，内置 Daimon 1.0.24。它提供带 `Content-Length` 分帧的双向 FD JSON-RPC，具有模型目录、会话创建、发送、取消和权限交互。Lumo 使用官方启动器与内置 Node，通过独立运行脚本适配现有 ACP 引擎，无需安装其他 CLI。

配置从 `~/Library/Application Support/kimi-desktop/daimon-share/daimon/config.json` 读取。Lumo 创建独立的原生会话状态，始终使用 `origin: client`、`activate: false` 和逐次确认权限；不会激活桌面当前会话。账号与模型临时副本使用私有目录和 0600 文件，原生生成的模型凭据也放在临时目录，退出后清理。原始配置保持不变，全部 ACP 输出对借用凭据脱敏。

已经通过的实际验证：

- 生产检测流程在没有独立 `kimi` 命令时识别 Kimi 聊天版；检测只执行只读控制接口，不创建会话或访问模型。
- 读取 4 个原生模型：`k2d8-preview`、`k3-agent`、`k3d1-agent`、`k3d2-flash`，默认值跟随桌面配置；可按会话设置模型与思考深度。
- 通过 Lumo 的 Rust 生产启动器和会话引擎完成回答，重启进程后恢复同一会话并正确记住上一轮测试代号。
- 通过同一生产引擎取消首轮任务，重启进程后立即恢复并完成下一轮回答。
- 原生桥接完成 Shell 逐次权限确认与实际执行、取消、取消后的继续对话。
- 10 项脚本回归覆盖 UTF-8 分帧、抢先到达的通知、文本去重、工具事件、拒绝授权、取消后继续、模型设置、凭据脱敏、历史恢复、并发连接隔离和不支持 MCP 时的结构化错误。
- 前端全量 182 个文件、1531 项测试通过；会话引擎原有 57 项、安装探测 5 项、账号存储 4 项、桌面运行时原有 12 项回归通过，另有新增 MCP 降级回归通过。桌面类型检查、前端构建、架构检查及相关格式和静态检查通过；Swift 缓存使用临时目录。

可重复的生产验收命令（使用已有登录并发出少量模型请求）：

```sh
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib installed_kimi_chat_uses_its_own_runtime_and_detects_without_a_cli -- --ignored --nocapture
LUMO_QA_DESKTOP_AGENT=kimi LUMO_QA_NATIVE_MODEL=k3d2-flash cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib installed_desktop_conversation_and_restart_use_the_production_launcher -- --ignored --nocapture
pnpm --filter @lumo/desktop exec vitest run tests/kimi-desktop-bridge.test.ts
```

当前范围是 macOS Kimi 聊天版的文本与工具任务；附件、外部 MCP 服务器和其他系统的 Kimi 原生后台尚未接入，未声明相应能力。已有独立 CLI 与自定义命令仍优先保留。

早期生成的 `.app` 验证包不含下述 MCP 修复。当前验收入口为仓库中的 `pnpm desktop`，运行 `target/debug/lumo` 和 `http://127.0.0.1:1420` 开发服务器。

## Kimi 普通消息被自动附带的 MCP 阻断

实际界面中发送 `123` 也返回「Kimi 聊天版连接暂不支持外部 MCP 服务器」。原因是 Lumo 会将自动附带的记忆、浏览器等内置服务汇集成 `lumo_tools`；先前 Kimi 桥接器对非空 `mcpServers` 返回未指明服务名称的普通错误，现有 ACP 可选服务恢复逻辑无法识别应跳过哪项，于是终止整个任务。早期真实模型验收没有附带这些服务，未覆盖这条路径。

修复使桥接器在修改原生会话前返回 `-32001` 和 `data.mcpServer`，复用现有的逐项跳过与非致命提示。新建与恢复会话采用相同行为，不修改用户保存的 MCP 配置。

- 新增桥接回归先复现旧实现缺少结构化服务名称的失败，修复后通过。
- 新增 Rust 回归通过实际工具目录注入汇集 `lumo_memory`，验证内置 `lumo_tools`、外部 stdio 和 HTTP MCP 都被逐项跳过，首次与恢复会话均能完成普通消息。
- 真实 Kimi 账号通过生产启动器和会话引擎验收：请求附带内置记忆与外部 MCP，首次和重启续聊都发出两项跳过提示并完成模型回答。
- 从当前仓库运行 `pnpm desktop` 重新启动开发桌面端，确认主进程为 `target/debug/lumo`，安装版 `Lumo.app` 未运行。此次未重新打包应用。

## 官方 Pi Roam 1.10.0 原生接入

用户安装的是官方 `https://pi.dev/roam` 的 Pi Roam，而旧的 Pi (ACP) 连接针对独立 `pi-acp` 适配器。现新增 `pi-roam` 内置连接，保持旧 `pi` 及自定义配置。升级旧快照会补齐 Pi Roam，不改写已有 Pi ACP 的命令、名称或参数。

本机安装路径 `~/Applications/Pi Roam.app`，版本 1.10.0；使用内置 Node v26.15.1、官方 Chord 客户端及原生 `server.sock` / `/chord`，连接已运行的默认 Pi。原生登录由官方 owner sign-in 流程签发，结束只撤销本次连接的临时登录。未读取、解密或复制供应商密钥，未停止或重新配置用户已有后台。

已通过：

- 生产检测入口验证安装完整性、原生服务握手；检测不创建原生会话或请求模型。
- 模型发现读取到 Google 的 25 个模型与 DeepSeek 的 2 个模型，并沿用原生默认 DeepSeek V4 Pro。实际推理测试显式选择原生 DeepSeek V4.1 Flash。
- 适配脚本通过原生模型返回 `PI_ROAM_BRIDGE_OK`。
- Lumo 生产启动器和会话引擎的真实对话两轮均返回 `LUMO_CONNECTION_OK`；第二轮关闭并重启桥接进程后恢复原生历史，提示词没有重新提供标记。
- 生产引擎停止首轮，再通过新进程恢复原会话并回答成功，无忙碌状态残留。
- 恢复后的原生 `read` 工具只读取新建的临时测试文件，Lumo 收到 `tool_call`、完成状态及 `ROAM_NATIVE_READ_628` 正文；最终原生模型状态确认为所选 DeepSeek Flash。
- 两轮生产引擎验收均附带自动 `lumo_tools` 与外部 MCP 测试项，逐项跳过并发出说明，普通对话和恢复均未受阻。

限制：当前支持 macOS 上官方桌面包 1.10.x 的默认本地实例，需要先打开 Pi Roam 并启动后台。当前接收文本输入，原生工具权限与交互在 Pi Roam 中管理；Lumo 注入的 MCP 暂不转接，可在 Pi Roam 中配置原生 MCP。生产引擎验收运行的是仓库开发代码，未启动系统安装的 Lumo 应用。

验收入口沿用 `installed_desktop_conversation_and_restart_use_the_production_launcher`，设置 `LUMO_QA_DESKTOP_AGENT=pi-roam`、`LUMO_QA_NATIVE_MODEL=<原生供应商 id>/<原生模型 id>`；增加 `LUMO_QA_CANCEL_FIRST=1` 验证停止和接续。供应商 id 由本机 Pi Roam 分配，测试命令不硬编码到代码中。

最终回归：前端 184 个文件、1539 项测试全部通过（Swift 测试使用临时模块缓存）；会话引擎 58 项通过、15 项需显式启用的真实客户端测试默认忽略，Pi Roam 的检测、两轮续聊、停止后接续均已单独启用通过。Pi Roam 脚本 7 项回归及旧快照目录兼容测试通过；将历史边界条件临时改错的隔离变异测试会因重放旧回答而失败，验证了防重放用例的有效性。TypeScript、生产前端构建、修改文件 ESLint/Prettier、原生适配模块 Rustfmt 与差异空白检查通过。构建仍有既有的混合导入和大分块提示。开发桌面端已重新运行，入口为仓库 `target/debug/lumo`，Vite 为 `127.0.0.1:1420`。

## 合并主线后的兼容验证

分支从 `503f090` 快进到远端 `main` 的 `cecc34e`，接入 16 个主线提交后恢复本地桌面 Agent 改动。两边共同修改了 10 个文件，实际产生 7 个文件的内容冲突。

冲突处理保留主线的三种连接方式切换、统一检测列表、模型选择补丁过滤、账号登录会话管理及中英文界面。桌面安装缺少兼容入口的可见性改为通过主线的 `detectedLaunchAgents` 提供；下拉框保留所选桌面安装，但只有 `installed` 为真时才加载模型目录，启动条件继续由 `inspectLaunchSelection` 校验。新增中英文组件回归覆盖这些行为。

原生层保留主线的 ZCode macOS 支持、Skydive 启动与预热流程、DeepSeek 思考模式和禁用原生 Web Search 的处理，再加入 Cline 凭据配置、桌面运行时准备和 ACP 取消逻辑。管理页面保留 ZCode 的账号入口限制，同时为其他桌面 Agent 保留独立 CLI 安装与账号管理。

合并后重新执行的验证：

- 桌面前端全量 192 个文件、1573 项测试通过；Swift 模块缓存使用临时目录。
- Rust 会话引擎 59 项通过，15 项需要显式启用的真实客户端测试保持忽略。
- Rust `desktop_agents` 14 项通过、5 项忽略；其中包含与引擎测试重叠的 Cline 和 MCP 回归。
- Rust 账号存储 6 项、CLI 探测 5 项、Agent 发现 4 项、ZCode 2 项通过；CLI 探测另有 1 项真实环境测试保持忽略。
- 桌面 TypeScript 检查、生产前端构建、15 个改动源文件与测试文件的 ESLint/Prettier、工作区依赖检查、原生契约生成检查、架构检查和暂存区及工作区差异空白检查通过。构建仍有混合导入和大分块提示，前端测试有不影响结果的 jsdom Canvas 提示。
- 临时禁用桌面安装的列表回退后，新增组件回归会因遗漏桌面条目而失败；恢复实现后 3 项组件回归重新通过。

本次验证针对 `cecc34e` 与未提交桌面 Agent 改动组合后的工作区，未重新执行需要真实模型账号的验收，也未重新打包或发布桌面应用。

## 成功对话后仍显示「状态待确认」

Hermes、Cline、Kimi、Pi Roam 和 Pi (ACP) 的部分原生入口不提供登录状态查询，探测只能返回 `unknown`。原管理页直接将此结果显示为「状态待确认」，没有结合 Lumo 已保存的成功执行记录；再次检测也只会得到相同的原生状态。

管理页现在独立呈现「对话已验证」：当前安装存在、登录状态未知，且已保存的默认原生账号执行记录包含成功终态与可见输出时，显示该标识并说明账号与模型仍由原生客户端管理。原生检测结果保持原样，当前明确的未登录、不可用或缺少安装不会被历史成功覆盖。导入文本、未完成的中间片段、失败/取消任务、自定义 API 和其他账号不作为默认连接的验证依据。

验证结果：

- 修复前使用实际发送与事件处理路径复现四个 Agent 的成功任务结束后状态仍为 `unknown`；修复后的生命周期回归同时覆盖 Pi (ACP)。
- 实际管理页面的中英文组件回归覆盖五个 Agent，从待确认到「对话已验证」，重新检测后标识仍保留，旧的「首次对话将验证」说明被成功记录说明替换。
- 记录筛选覆盖账号、模型配置、终态与可见输出边界；已有归档输出可通过保存的可见进度元数据验证，不解压历史正文。
- 隔离的 Vite 转换临时忽略成功历史时，中英文管理页面用例均因重新显示待确认而失败；生产源码未被修改。
- 桌面前端全量 193 个文件、1600 项测试通过；桌面类型检查、生产前端构建、相关 ESLint/Prettier 与差异空白检查通过。构建和 jsdom 仍有此前记录的非阻断提示。本次不发起真实模型请求。
