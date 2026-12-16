# Agent 历史会话导入

本轮在“从 Agent 导入”中增加独立的“历史会话”入口。底层适配覆盖当前 17 个内置 Agent；按用户后续要求，界面来源列表只显示检测到已安装的 Agent。选定来源后可扫描默认目录，也可手动选择其历史目录。

## 实现范围

- 自动发现常见本机历史目录；尊重已接入的配置目录环境变量，也可手动选择目录。
- 预览会话标题、项目路径和记录时间；支持搜索、选择和项目映射，每批最多 100 个会话。
- 将可读取的用户消息、助手回答、工具记录和压缩摘要保存为独立 Lumo 会话。
- 同一来源版本重复导入会去重；重新扫描发现更新后导入新副本，已有续聊内容保留。
- 导入后可以使用 Lumo 现有上下文准备流程继续任务。导入过程不提交模型任务，不恢复历史工具执行，也不迁移审批和队列。
- 文件读取、SQLite 和现有引擎的会话协议共同承担来源适配。不存在或不支持的格式会报告原因。

“全部 Agent 接入入口”不代表每一家、每一个版本的私有存储格式都已经获得厂商兼容认证。实际可导入性取决于来源是否有受支持的本机记录、可读导出，或可用的会话列表与历史加载接口。

界面中的“自动关联原项目”会按历史目录匹配 Lumo 已有项目，未匹配时保留原目录。手动目标显示为“导入到项目：项目名”，菜单附带项目路径，说明选中的历史会话将归入该项目并使用该项目目录继续任务；例如“Lumo”是项目名称。

| Agent | 读取路径或方式 |
| --- | --- |
| Codex | 活跃与归档 rollout、JSONL、gzip/Zstd；原生历史分页接口回退 |
| Claude Code | projects 下的 JSONL、主分支和并行工具结果 |
| Cursor | 会话 JSON/JSONL、文本记录、store.db；ACP 回退 |
| OpenCode | SQLite session/message/part、旧文件存储；ACP 回退 |
| CodeBuddy | 可读项目/会话记录；ACP 回退 |
| Gemini CLI | 旧 JSON、新 JSONL、内容更新、删除、重排和回退记录 |
| Antigravity | 可读会话导出及 ACP 接口；brain 中的计划文件不作为聊天导入 |
| Kiro CLI | payload 事件记录、可识别的会话数据库；ACP 回退 |
| Qwen Code | JSONL 及 Google parts 消息结构；ACP 回退 |
| DeepSeek Harness | DSH_HOME/sessions、按版本选择日志、拼接 Zstd 帧和公开消息事件 |
| ZCode | 会话列表、session/read，以及可读导出 |
| OpenClaude | OPENCLAUDE_CONFIG_DIR 或 .openclaude/projects；不借用 Claude Code 的来源目录 |
| Pi | session/message 树、parentId 分支、压缩摘要、上下文编辑和自定义会话目录 |
| oh-my-pi | 可识别的 session/message 树和 ACP 接口 |
| Hermes | state.db 的会话与消息，以及可读导出 |
| Cline | API conversation JSON 等可读记录；ACP 回退 |
| Kimi | context JSONL 等可读消息记录；ACP 回退 |

## 关键实现

- `agent_history.rs`：来源预览、导入编排、来源身份、宿主幂等发布和消息标识命名空间。
- `agent_history/files.rs`：目录发现、限量预览、流式 JSONL/gzip/Zstd 读取、旧 OpenCode 文件布局。
- `agent_history/databases.rs`：只读 SQLite 快照、每个会话的版本判断、批量工具记录读取和 Cursor 根节点解析。
- `agent_history/parse.rs`：消息归一化、分支选择、并行工具结果、Gemini 更新与回退、来源摘要。
- `engine_history.rs`：使用已有引擎进程读取历史，不调用 prompt/start/send 一类任务接口；ACP 回放单独收集。
- `AgentHistoryImport.tsx`：来源选择、过滤、项目关联、导入结果和打开会话。

复用已有 `host_sessions::commit_creation`、宿主事件回放及 `transcript_payload`。新增一个直接依赖 `zstd`，用于 DSH 默认历史格式和其他 Zstd JSONL；不引入新的 Agent SDK 或脚本运行时。

## 已验证

实际执行的检查：

| 检查 | 结果 |
| --- | --- |
| Rust 导入专项 | 23 项通过；包含导入的 history/context 相关检查共 50 项通过 |
| 历史协议专项 | 3 项通过，覆盖跨会话通知、错误会话回执和过大的列表 |
| 引擎回归 | 40 项通过；10 项需要真实模型或账号的测试保持忽略 |
| 前端会话、历史窗口、宿主发布等 | 5 个文件、27 项通过 |
| TypeScript 与生产前端构建 | 通过 |
| 本轮前端和验证脚本 ESLint、Prettier | 通过 |
| macOS 原生界面验收 | 实际 WebKit 窗口、Tauri IPC、SQLite 持久化；17 个 Agent 名称对应的格式样本通过 |
| 历史协议验收 | ACP、Codex、ZCode 三条路径通过 |
| 导入后继续任务 | 已将旧问题与回答带给新原生会话，并收到完成结果 |
| 来源文件保护 | 验收样本在导入前后逐字节一致 |

原生验收通过 `scripts/verify-agent-history-native.mjs` 自动构建并启动应用。它从 `AGENTS` 动态生成矩阵，不将安装目录中 Agent 的数量作为调度能力的上限。DSH 样本使用实际公开消息事件结构；支持时使用 Node 内置 Zstd 编码生成压缩样本。其他厂商的样本代表已接入的格式家族，不等同于逐家真实账号端到端测试。

机器可读结果在 `work/agent-history-native-result.json`，其中 `fixtureOnly: true` 明确标注测试边界。测试对端只响应本机协议，不调用付费模型。

第二轮复查于 2026-12-16 完成，重新执行了 50 项 history/context 相关测试和 40 项引擎回归，均通过。原生自动验收也再次通过 17 个来源样本、3 类协议、来源字节不变、去重、持久化和带旧上下文继续任务；ACP 样本现在主动发送其他会话的通知，以验证过滤行为。

另已构建并自动启动完整的 `Lumo History Preview.app`，在独立应用目录中手动检查设置入口、17 个来源选项、搜索、选择、导入状态和打开会话。真实数据检查读取了本机 Codex 活跃/归档历史，并成功导入一条已有的 Zstd 压缩会话，显示原问题和回答；退出并重启应用后，该会话仍可正常打开。没有向真实模型发送续聊请求。

预览应用位于 `apps/desktop/src-tauri/target/debug/bundle/macos/Lumo History Preview.app`，使用 `studio.lumo.preview.agent-history` 的独立数据目录。

第二轮修复后的完整应用已重新打包并启动。界面复验确认，旧版本导入过的真实 Codex 会话会显示“有更新 · 导入新副本”，允许用户取得修正副本，已有会话继续保留。

## 审查期间完成的修正

| 具体情况 | 修正与验证 |
| --- | --- |
| SQLite 中其他会话增加消息，旧会话也被标成有更新 | 改为会话元数据和消息时钟；专项测试验证无关写入不改变版本、相关写入拒绝旧版本 |
| 多个导入会话都从第 0 条消息开始编号 | 发布时加入会话命名空间；持久化测试及原生脚本检查消息标识全局唯一 |
| Claude 并行工具结果不都在最后一条 parentUuid 链上 | 按保留的工具调用和同批助手消息保留配对结果 |
| Gemini 回退、删除或重排后再次追加消息 | 单调分配消息标识，按来源语义处理回退和更新 |
| Codex 文件从 sessions 移到 archived_sessions | 来源身份使用配置空间及原生 ID，归档移动不改变导入命令身份 |
| OpenClaude 与 Claude Code 使用不同配置目录 | 分别发现自己的来源，避免混入另一工具的历史 |
| 大 JSON 容器复制、过大的文本和分支索引 | 取出数组所有权、约束正文和索引规模，工具大记录复用按需存储 |
| Codex 的环境说明早于实际用户任务，预览误用环境文本作标题 | 跳过已知注入上下文的标题候选，并读取实际 user_message；专项测试确认上下文仍被保留 |
| Pi 已放弃分支上的 context_edit 修改了公共祖先 | 延后到分支选择完成后，仅应用保留分支的编辑，限制编辑记录总量 |
| ACP 回放中混入其他 sessionId 的通知，或加载回执指向其他会话 | 按请求会话过滤通知，并拒绝冲突的加载回执；真实本地进程测试覆盖两种情况 |
| 旧 OpenCode ID 含路径跳转或指向符号链接目录 | 校验单个路径组件并拒绝链接目录；测试确认不会读取来源外的数据 |
| Codex 历史回退事件被忽略 | 按明确的用户轮次边界移除撤销后缀；边界不足时拒绝导入 |
| 旧 OpenCode 多文件与协议分页列表缺少总量限制 | 多文件共享 64 MiB / 50,000 条目预算；协议列表限制 64 MiB / 10,000 条目 |
| 旧 OpenCode 内容块顺序不确定，部分来源消息时间丢失 | 按文件名排序内容块，保留数据库及嵌套时间字段；测试检查顺序和时间 |
| DSH user/message 的 data 不是对象 | 返回明确的读取错误，避免解析 panic |
| 解析修复后未变化的来源仍命中旧导入回执 | 导入回执及会话标识加入转换版本；允许导入修正副本并保留旧会话，同一转换版本继续去重 |

## 当前边界

本轮完成的是历史信息迁入和通用上下文继续。没有实现双向同步、后台监听、跨工具原生运行状态迁移或项目文件时间点恢复。同步更新采用手动重新扫描并导入新副本。

模型实际看到的历史仍受现有上下文窗口限制；保存了完整可见文本不意味着每轮都发送全部历史。图片记录保留来源提示，缺失或不可访问的附件不会被还原。私有二进制格式、云端未落盘历史及不提供历史接口的版本，需要来源工具提供可读导出。

当前每批最多 100 个会话；公共正文和单次 JSON/数据库读取设置了容量上限，超过范围会明确拒绝。SQLite 的版本判断针对正常 CLI 写入；绕过 CLI 直接修改 SQL 内容且不更新时间字段的情况不属于同步保证。

JSONL 预览最多读取约 256 KiB 前缀；如果标题所需的任务记录在该范围之后，会使用文件名。导入时仍会读取并校验完整受支持记录，不会把预览前缀作为完整会话发布。

离线 Codex 回退需要明确的 user_message 轮次标记；缺少标记时会拒绝该条导入并提示先从来源工具导出，不会根据环境说明等 role=user 记录猜测回退边界。

最终审查见 [ponytail-review 审查记录](agent-history-import-review-2026-12-15.md)。

## 界面留白跟进（2026-12-16）

按用户截图修正局部间距：模式切换栏与导入内容之间为 16px，来源行与搜索/项目行之间为 12px，设置页同行控件之间为 12px。通过外层 `role="group"` 和相邻行选择器限定范围，资源配置内部的分类标签及已显示目录路径的间距不会叠加。

Vite 生产产物和 LESS 编译通过；Prettier、`git diff --check` 通过。Impeccable 的布局扫描未发现目标问题；全量变更扫描提示的 `mini-workbench-body > aside` 右边框是原有缩略工作台的结构分隔，不属于本次导入布局。

已重新打包并启动完整 macOS 应用，分别检查 1050px 最小窗口和放大后的窗口。模式栏与内容、来源行与搜索行、同行控件之间均出现预期留白，控件未重叠或溢出，历史搜索及“有更新 · 导入新副本”状态正常。

最新一轮复验中，完整 `tsc -b` 已通过；Vite 生产构建、原生自动验收及 macOS 打包也通过。

## 来源与项目选项跟进（2026-12-16）

历史来源选择器与资源配置导入保持一致，仅列出安装检测中 `installed: true` 的 Agent。没有已安装 Agent 时清空旧预览和选择，禁用导入并提示用户安装或重新检测。底层全部格式的适配范围保持有效。

原生自动验收增加了来源菜单过滤、零安装状态、恢复安装后的重新扫描，以及项目选项名称和目录说明检查，全部通过。完整应用中实查来源菜单只显示当前已安装的 Codex、Claude Code 和 Cursor；项目菜单显示“自动关联原项目”及“导入到项目：Lumo”，附带目录，选择后显示对应的用途说明。

## 复验

```sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0 cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib agent_history
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib engine::tests
pnpm --filter @lumo/desktop exec vitest run tests/host-sessions.test.ts tests/sessions.test.ts tests/single-turn-preparation.test.ts tests/history-index.test.ts tests/history-window.test.ts
pnpm --filter @lumo/desktop build
node scripts/verify-agent-history-native.mjs
```
