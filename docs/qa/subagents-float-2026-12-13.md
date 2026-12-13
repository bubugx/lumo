# 会话浮窗子智能体验收

日期：2026-12-13。平台：macOS arm64，实际 Tauri / WebKit 应用。

## 交互与范围

- 在现有会话执行概览浮窗中增加“子智能体”区块。只有消息中存在真实派工记录时显示；普通会话、普通工具调用、已配置的团队角色都不触发显示。
- 摘要展示总数和执行中/失败数量；点击后打开现有右侧工具面板中的“子智能体”标签页，再点击单个子智能体查看任务、状态、模型信息（协议提供时）与返回结果。
- Codex 按原生线程 ID 去重；Claude 保留结果中的原生 agentId，并将 resume 调用合并到同一个子智能体。
- 工具调用完成不代表子任务完成。缺少明确结束状态时显示“状态未确认”，不会自动标记成功。
- 列表和详情都在右侧工具标签页内查看，未使用弹层，未新增工具栏常驻按钮或工具启动器入口。重复打开复用同一会话的标签页；收起后重开保留查看位置，关闭通过现有标签页关闭按钮完成。
- 标签页内容按会话隔离；切页后隐藏，返回聊天时恢复。浮窗摘要的隐藏不影响已打开的工具标签页。
- 超长任务和结果沿用执行记录归档，点击详情按需读取全文。Codex 归档摘要保留全部子智能体 ID 和状态，不受普通预览的 8 项数组/40 个字段限制。

## 跨 CLI 原生链路

运行 `node --experimental-strip-types scripts/verify-subagents-native.mjs`。脚本使用独立的应用标识 `studio.lumo.qa.subagents`、临时项目和四个独立 CLI 进程。

应用组件、原生适配器、进程管道、宿主持久事件、store 和 WebKit 交互均使用生产实现。模型输出由 `apps/desktop/tests/fixtures/subagents-peer.py` 提供，不能把本测试解释为四款在线模型/账号均已完成真实推理。

| 协议 | 原生输入 | 验收内容 |
| --- | --- | --- |
| Codex | collabAgentToolCall、agentsStates | 3 个子智能体、2 个完成、1 个失败；派工/等待去重；任务与结果 |
| Claude | Agent tool_use、tool_result、tool_use_result | 同上；结果合并、原生 agentId 保留 |
| ACP | tool_call、tool_call_update、rawInput/rawOutput | 同上；仅带状态和输出的增量更新保留原派工输入 |
| Zcode | tool.updated、input/result | 同上；仅带结果的增量更新保留原工具名称和输入 |

完整机器结果保存于 `work/deploy/subagents-native/result.json`。

原生最终结果为 `passed: true`，`viewer: existing right tool panel`。四种协议分别验证了打开右侧标签页、列表/详情导航、任务内容/结果实时更新、返回列表焦点、收起后重开复用标签、关闭工具标签。另通过：普通会话隐藏入口、工具启动器没有常驻入口、45 个子任务归档/全文读取/重载、会话隔离与跨页恢复、深色主题以及 800×650 窄窗口边界。

生产组件的浏览器视觉核对截图：

- `work/deploy/subagents-panel/screenshots/list.jpg`
- `work/deploy/subagents-panel/screenshots/detail.jpg`

## 自动检查

- 桌面端全套 Vitest：91 个文件，563 项测试通过，其中 10 项子智能体状态/结果测试、4 项子智能体工具面板导航测试。
- 桌面端两套 TypeScript 检查通过。
- 改动的 TypeScript/脚本 ESLint、Prettier 与 diff 空白检查通过。
- Rust `transcript_payload::tests`：4 项通过，包含 45 个子智能体归档后保留 ID/状态并可完整还原。
- Rust 原生 Codex 子会话隔离回归：1 项通过，子会话回复/用量/结束事件不能覆盖主会话。

复现命令：

```sh
pnpm --filter @lumo/desktop exec vitest run
pnpm --filter @lumo/desktop run check
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml transcript_payload::tests --lib
node --experimental-strip-types scripts/verify-subagents-native.mjs
```

## 在线 CLI 尝试与限制

另外尝试了本机安装的 Claude Code 2.1.318 的真实心算派工：CLI 返回 `Not logged in · Please run /login`，未计入通过。

本机 Codex 的真实心算派工在 90 秒内未结束，已停止该次测试，未计入通过。尝试结果分别保存在 `work/deploy/subagents-live/claude-result.json` 和 `work/deploy/subagents-live/codex-result.json`。

ACP 协议并未规定统一的子智能体事件。本实现只识别带明确子任务类型和任务内容的 Task/Agent 派工记录，不根据普通工具标题猜测子智能体。不同 ACP CLI 的专有格式和在线账号环境需要分别验证；当前测试不宣称覆盖每款 CLI 的所有版本。
