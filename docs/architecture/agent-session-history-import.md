# Agent 历史会话导入与同步可行性调研

调研日期：2026-12-15。基于当前工作区代码、已安装 CLI、本机历史文件的只读结构检查，以及上游源码与协议。

范围补充：Codex、Claude Code、Pi 是最初的调研示例。后续开发已经将底层历史适配扩展到当前调度列表中的全部 17 个 Agent，并提供自定义 Agent 的会话协议回退；按用户后续要求，界面只显示已安装的来源 Agent。本文关于“当前代码”的描述是开发前的调研快照；已实现的能力、格式范围和验证边界见 [历史会话导入验收记录](../qa/agent-history-import-2026-12-15.md)。

## 结论

可以实现 Codex、Claude Code、Pi 的历史会话导入，并支持用户在 Lumo 中基于这些历史继续任务。建议将能力明确拆开：

| 能力 | 可行性 | 实现边界 |
| --- | --- | --- |
| 导入并查看、搜索旧会话 | 高 | 读取本机历史，转换为 Lumo 会话；保留原始来源和记录 |
| 换 Agent 后基于旧会话继续 | 高，但上下文有损 | 创建新原生会话，携带历史文本、摘要和按需读取入口 |
| 用同一 Agent 原生续聊 | 有接口基础，需要逐个验证迁移 | 必须让目标 CLI 存储能够找到原生历史，不能只填写会话 ID |
| 持续同步原工具新增历史 | 可行 | 建议单向增量同步；Lumo 续聊创建独立分支 |
| 两端同时修改同一个原生会话并自动合并 | 不建议作为首期能力 | 涉及执行锁、分支、压缩、工具调用配对和上下文冲突 |

“导入历史”“原生上下文恢复”“恢复项目文件”是三件事。聊天和工具记录不能重建原工具的运行进程，也不能保证项目文件回到历史时刻。

本次没有实现产品功能，没有调用模型执行任务，也没有改写原工具的会话目录。

## Lumo 当前具备的基础

### 导入入口目前只处理资源

[`agent_import.rs`](../../apps/desktop/src-tauri/src/agent_import.rs) 扫描 MCP、规则、Skills 和工作指引文件，并通过资源注册表去重。它没有扫描或发布任务会话。

[`AgentImport.tsx`](../../apps/desktop/src/components/AgentImport.tsx) 的分类是 `mcp / skill / rule / instruction`，结果写入 `resources`。当前来源列表还要求 CLI 已安装；历史文件导入应允许用户从已经卸载的工具或手动选择的目录导入。

历史会话应成为单独的导入类别和后端流程，产出 `Session`，而不是伪装成 `Resource`。现有 `agent-imports.json` 也不足以承担持续同步的状态管理。

### 会话模型可以承载标准化历史

[`types.ts`](../../apps/desktop/src/lib/types.ts) 已有：

- `Session`：名称、工作区、Agent、创建时间、消息、原生会话映射。
- `Message`：角色、时间、附件、模型信息和内容区块。
- `ToolBlock`：`text / thought / tool / plan / log`。

普通文字、用户问题、助手回答、可用图片和工具记录可以映射到这些结构。原始工具参数、结果、调用 ID、分支信息仍需要来源记录或旁路存储，不能仅依赖展示文本保真。

历史工具记录只能作为记录展示，不能生成新的执行、待审批动作、队列任务或可用的文件回退检查点。

### 已有通用续聊的上下文传递路径

[`host_preparation.rs`](../../apps/desktop/src-tauri/src/host_preparation.rs) 在找不到匹配的 `nativeIds` 时，会将已有对话拼接为上下文后启动新会话。因此，导入后的会话具备继续讨论的基础，不必先实现每个工具的原生迁移。

但当前行为有明确限制：历史窗口以约 **32,000 个 UTF-16 单元**为预算，主要携带 `text` 区块和附件路径；`tool / thought / log` 不会自动作为完整上下文发送。导入 100 轮对话不等于下一次请求会获得这 100 轮的全部内容。

[`memory/runtime.rs`](../../apps/desktop/src-tauri/src/memory/runtime.rs) 有历史压缩和检索能力，但压缩路径会检查旧用户消息是否已经具有记忆覆盖。导入的历史不应被假定已经进入记忆库。应补充可检索的历史索引和明确的历史读取入口，并保留证据来源；历史内容也不应直接变成新的长期用户偏好。

### 原生恢复接口存在，存储隔离是关键

- [`providers/codex.rs`](../../apps/desktop/src-tauri/src/providers/codex.rs)：已有 `thread/resume`。
- [`providers/claude.rs`](../../apps/desktop/src-tauri/src/providers/claude.rs)：已有 `--resume`。
- [`providers/acp.rs`](../../apps/desktop/src-tauri/src/providers/acp.rs)：已有能力检查和 `session/load`；加载期间的历史回放会被排除在本轮新输出之外。
- [`providers/codex_fork.rs`](../../apps/desktop/src-tauri/src/providers/codex_fork.rs)：已有分页读取、按边界分支、历史回读核验和目标状态处理。

[`agent_storage.rs`](../../apps/desktop/src-tauri/src/agent_storage.rs) 明确只初始化配置与认证，不复制会话、缓存、日志和数据库。默认 Codex、Claude 运行在 Lumo 自有目录，命名账号实例还有自己的隔离目录。

因此，发现用户原目录中的原生 ID 后直接写进 `nativeIds` 并不能可靠恢复。原生绑定至少需要对应工具、账号实例、目标存储、工作目录和当前配置作用域；现有原生映射键还包括模型、权限等维度。

### 可以复用读取与发布基础，但不能直接复用分析产物

[`plugin_execution.rs`](../../apps/desktop/src-tauri/src/plugin_execution.rs) 已有受限的历史目录列举和分块读取，覆盖 Codex 活跃与归档会话、Claude 等来源；当前没有 Pi 来源。

[`plugins/agentplay/engine/parsers.ts`](../../plugins/agentplay/engine/parsers.ts) 已解析部分历史格式，但产出的是执行分析元数据，不能作为完整聊天迁移格式。其扫描服务还有单文件 16 MiB、单次累计 128 MiB 的限制，不能直接作为本功能的导入上限。

[`host_sessions.rs`](../../apps/desktop/src-tauri/src/host_sessions.rs) 的 `commit_creation` 提供宿主拥有的幂等创建和事件发布基础。正式导入应沿用宿主发布与快照协调机制，避免多个客户端或旧快照覆盖刚导入的会话；同步来源游标和导入回执应与发布结果保持一致。

## 三个工具的来源与恢复能力

### Codex

常见本机来源是：

```text
$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl
$CODEX_HOME/archived_sessions/...
默认 CODEX_HOME = ~/.codex
```

`history.jsonl` 主要是输入历史，不能视为完整对话来源。也不能只读 SQLite 中的标题和索引来替代完整会话。

本机记录可见 `session_meta`、`response_item`、`event_msg`、`turn_context` 等类型，能够取得会话 ID、项目目录、时间、CLI 版本、用户和助手消息，以及工具调用与结果。需要避免将事件和响应中的重复表示导入两次；压缩、回退、分支和未知记录必须单独处理。

本机已安装 **codex-cli 0.177.4**，生成的协议 Schema 确认存在：

- `thread/list`：分页发现会话，可按项目、来源、归档等条件筛选。
- `thread/read`：读取元数据或兼容的完整历史。
- `thread/turns/list`、`thread/items/list`：分页读取内容；新版本推荐这些接口，避免完整历史一次性灌入。
- `thread/resume`、`thread/fork`：恢复和创建原生分支。

上游还支持历史压缩和分页存储演进。因此建议优先通过适配后的 CLI 读取完整历史，文件读取作为兼容及离线回退，不能假定所有版本都只有一种 JSONL 布局。

跨存储原生迁移需要额外 PoC：`thread/fork` 的 `path` 字段标记为不稳定；`thread/resume.history` 明确标注仅供 Codex Cloud 使用、不要使用。不能把这两个字段当成稳定的通用导入 API，也不能假定复制一个 rollout 文件就覆盖所有版本的数据依赖。

默认迁移目标应是 Lumo 拥有的原生副本或分支；直接指向用户原存储续写属于另一种共享存储模式，会涉及原工具的执行锁和后续写入。

### Claude Code

常见本机来源是：

```text
$CLAUDE_CONFIG_DIR/projects/<编码后的项目路径>/<session-id>.jsonl
$CLAUDE_CONFIG_DIR/projects/<项目>/<session-id>/subagents/**
默认 CLAUDE_CONFIG_DIR = ~/.claude
```

目录名不能可靠地反推项目路径，应读记录中的 `cwd`。还要兼容项目路径编码、worktree 和自定义配置目录。

官方 Python Agent SDK 当前上游源码已经提供：

- `list_sessions()`、`get_session_info()`。
- `get_session_messages()`：沿 `parentUuid` 构造会话链，恢复并行工具结果。
- `get_subagent_messages()` 等子 Agent 读取辅助函数。
- `import_session_to_store()`：逐行、分批把本机会话及可选子 Agent 记录导入 SessionStore，建议用原记录 `uuid` 幂等去重。
- 会话分支及从 SessionStore 准备恢复会话的辅助实现。

这些源码说明“读取、迁移、恢复历史”已有官方实现可参考。Lumo 目前采用 Rust 驱动 CLI，不必为了导入功能引入 Python；可以按官方语义实现适配。具体 SDK 版本的辅助函数可用性需要单独确认，本次没有完成已发布 wheel 的内容核验。

本机 **Claude Code 2.1.318** 的帮助确认支持 `--resume`、`--fork-session` 和 `--session-id`。Lumo 现有适配器已经使用 `--resume`，但没有实现此次讨论的外部历史迁移。

不能将所有 JSONL 行当成用户或助手消息：`tool_result` 也可能出现在 user 类型记录里；还存在进度、系统记录、侧链、压缩摘要及子 Agent。导入应保留压缩摘要并明确历史可用范围，避免把不同分支拼成一段从未发生过的对话。

### Pi

Pi 的默认历史目录是：

```text
~/.pi/agent/sessions/<编码后的 cwd>/<timestamp>_<session-id>.jsonl
```

需要尊重 `PI_CODING_AGENT_DIR`、自定义 session 目录和相关设置，不能固定扫描默认路径。

当前上游 `SessionManager` 的文件格式为 **version 3**，首行包含 `type: session`、`id`、`cwd`、时间等。记录使用 `id / parentId` 组成树，还可能包含 `compaction`、`branch_summary`、`session_info`、`context_edit` 和扩展消息。文件顺序不是某一条对话分支的完整语义，应沿当前叶节点恢复分支，并应用压缩和上下文编辑规则。

Lumo 已通过 `pi-acp` 接入 Pi。仓库安装配置当前使用 `pi-acp` 和 `@earendil-works/pi-coding-agent`；旧用户可能来自旧 npm 包名，来源识别应按文件格式和用户配置进行。

检索到的 **pi-acp 0.0.36** 源码确认：

- 宣告 `loadSession` 和会话列表、分支、恢复等能力。
- `listSessions()` 会扫描 Pi 会话文件，不只读取 ACP 自己创建的映射。
- `findStoredSession()` 在映射缺失时也会按 Pi 会话 ID 查找文件，因此可以发现直接从 Pi 终端创建的历史。
- `session/load` 回放历史；`session/resume` 可恢复而不回放。
- 提供尚不稳定的原生分支接口，并校验分支没有改写来源文件。

这意味着 Pi 的历史导入不必完全依赖自制格式解析；可以选择协议列举与加载，或离线文件适配。需要扩展 Lumo 的会话发现流程，并按实际 `initialize` 能力与版本选择路径。

Pi 原生恢复也需要验证文件副本、ACP 映射、Pi 配置目录和扩展加载行为。Lumo 当前 `agent_storage` 没有为 ACP 统一提供 Codex/Claude 那样的目录隔离，不能假定这一层已经完成。

## 本次只读验证结果

| 检查 | 结果 | 证据边界 |
| --- | --- | --- |
| 本机 Codex 活跃会话 | 94 个 JSONL，合计约 2.12 GB，最大单文件约 902 MB | 检查时的快照，未计归档目录；活跃文件可能继续增长 |
| Codex 元数据 | 94 个文件都能读出会话 ID 和 `cwd` | 只检查首条元数据，不代表每个文件完整内容都已验证 |
| Codex 格式取样 | 完整读取 5 个小于 4 MiB 的文件，覆盖 5 个 CLI 版本 | 可识别文本、工具、推理记录和部分图片；样本没有损坏行 |
| Codex 取样限制 | 存在 `additional_tools`、`agent_message` 等需另行映射的类型 | 这只是结构和映射可行性探针，不是完整无损转换器 |
| 本机 Claude | CLI 已安装，默认 projects 下没有历史 JSONL | 恢复参数来自 CLI 帮助；解析语义来自官方 SDK 源码 |
| 本机 Pi | 没有默认历史目录，也没有可用 Pi CLI | 结论来自 Pi 和 pi-acp 源码，未做本机端到端恢复 |
| 原生续聊 | 未发送模型请求，也未恢复或修改真实旧会话 | 具备接口基础，尚无跨目录原生恢复验收结果 |

读取探针只输出结构、数量和类型，没有将用户消息正文或认证内容写入本报告。

大文件样本说明需要先建立轻量目录索引，然后按会话选择、流式解析、分批发布。当前 Lumo 的公共消息文本仍主要驻留快照，`transcript_payload.rs` 只为较大的工具、推理和日志内容做旁路存储；`conversation-search.ts` 也在内存中扫描消息。全量导入前应评估正文按需加载与持久化搜索索引，不能只依赖现有工具日志压缩来解决容量问题。

## 建议的产品流程

在“从 Agent 导入”中增加“历史会话”，使用共享入口、独立列表：

1. 自动发现来源，也允许选择目录；先列出标题、项目、时间、来源、已有导入版本和可继续状态。
2. 支持按项目、时间和选中会话导入，包含归档历史的显式选择。
3. 从记录中的项目路径关联已有工作区；路径不存在时允许映射到本机项目，也允许先查看历史。
4. 导入后可查看、搜索、引用历史，并明确原始来源。
5. “继续任务”默认新建 Lumo 分支，选择当前 Agent；具备已验证原生迁移能力时提供同 Agent 的原生继续方式。
6. 可选“同步来源的新记录”，状态和冲突按会话展示，不阻塞其他会话导入。

完整原始记录、可见聊天和模型实际可用上下文应分别保留。对于缺失附件、密文思考内容、已清理的工具输出，应明确不可用，不生成推测内容。导入记录不会让历史 MCP 调用重新执行。

## 建议的工程边界

新增独立的历史导入模块，例如 `session_import`，共享发现入口，使用逐工具适配器：

```text
发现来源与版本
  → 轻量会话索引
  → 读取选定历史 / 协议分页
  → 分支与压缩语义标准化
  → 原始记录和附件存档
  → Lumo 会话发布
  → 搜索与按需历史读取
```

建议的适配能力是 `discover / list / read / normalize`；原生能力独立为 `prepareContinuation`，只在对应实现经过验证时开放。

在会话上新增来源元数据，字段名称待实现时确定，至少包括：

- 来源工具、存储命名空间、原生 session ID、分支 ID、来源项目路径。
- 导入时间、来源版本、源文件或协议游标、完整记录引用。
- 已导入记录 ID、内容修订指纹、适配器版本、同步模式。
- 原生继续能力及其已验证的目标存储、账号实例和绑定范围。

去重键应包含来源工具、来源存储命名空间、原生会话 ID 和分支，消息再使用来源记录 ID。单纯用文件路径会在归档、移动、复制后重复导入；单纯使用 session ID 又可能把不同存储副本合并。没有稳定记录 ID 的旧格式需要可复验的记录指纹。

批量导入使用宿主幂等回执，允许中断后继续；每个会话独立报告失败。导入正文和来源游标应先持久化，再确认成功，避免重启后出现“标记已导入但没有内容”。

## 持续同步的语义

建议第一版支持单向 `来源工具 → Lumo 历史镜像`：

- 初次导入全量选定历史，后续按记录 ID、完整行偏移或协议游标增量获取。
- 文件增长只提交完整 JSON 记录；文件缩短、替换、分支变化或压缩后重新核对，不能一律当作 append-only。
- 文件监听配合启动及手动重新扫描；监听事件不能作为唯一事实来源。
- 原工具删除来源时，Lumo 保留已导入历史并标记来源缺失；用户删除或取消同步后，不应在下一次扫描中自动复活。
- 用户在 Lumo 继续任务后，续聊进入独立分支。原工具后续新增记录更新镜像，不能插进 Lumo 已经分叉的上下文。

这能支持“逐步迁移期间两边都在使用”的场景。双向同步同一个原生会话需要另行定义写入所有权和冲突协议，不应隐含在“导入”中。

## 分阶段落地建议

**第一阶段：历史迁入 + 通用继续。** 新增历史类别；优先 Codex、Claude，Pi 使用独立适配器接入；完成发现、预览、项目映射、选择导入、来源记录、去重和宿主发布。先复用已有上下文传递路径，但明确有限窗口，并为长历史提供读取入口。

**第二阶段：长历史与增量同步。** 增加正文按需加载、持久化搜索索引、带出处的任务摘要、历史工具结果读取，以及来源镜像的单向同步。历史检索与长期偏好记忆分开处理。

**第三阶段：逐工具原生继续。** 先用临时隔离目录和合成会话验证原生副本或分支迁移，再测试真实版本的恢复。需要覆盖 Codex 多种存储模式与压缩、Claude 主会话及子 Agent、Pi ACP 能力和映射。迁移不支持或绑定失效时，明确切换到通用上下文继续，不声称保留了完整原生状态。

正式实现的验收至少覆盖：重复导入、崩溃重试、损坏尾行、超大文件、归档和移动、分支与压缩、并行工具配对、缺失附件、项目路径迁移、账号实例隔离，以及导入和来源同步不会提交新的 Agent 任务。

## 主要外部依据

- [Codex App Server 官方源码与说明](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)。另使用本机 `codex app-server generate-json-schema --experimental` 验证了 0.177.4 的字段和不稳定接口说明。
- [Codex 会话协议源码](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)。
- [Claude Agent SDK 会话读取源码](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py)。
- [Claude Agent SDK 会话导入源码](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/session_import.py)。
- [Claude Agent SDK 恢复源码](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/session_resume.py)。
- [Pi SessionManager 源码](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/src/core/session-manager.ts)。
- [Pi RPC 说明](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md)。
- [pi-acp 说明](https://github.com/svkozak/pi-acp#readme)、[会话实现](https://github.com/svkozak/pi-acp/blob/main/src/acp/agent.ts)、[Pi 文件发现实现](https://github.com/svkozak/pi-acp/blob/main/src/acp/pi-sessions.ts)。

上游 main 分支会变化，以上判断以调研日读取到的源码为准。正式实现应固定版本，并通过能力探测与兼容测试确定实际开放的功能。
