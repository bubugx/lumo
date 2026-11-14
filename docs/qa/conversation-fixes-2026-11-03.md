# 会话交互修复验收记录

日期：2026-11-03。范围：本轮用户提出的 15 项客户端会话、模型、项目、输入与执行交互问题。

状态：代码修复及本地验收完成。用户随后明确要求恢复发布，现已完成 npm、服务部署、客户端下载及签名更新发布，并通过发布后检查；见 [本次发布记录](release-2026-11-03.md)。以下内容记录发布前的本地验收范围。

## 逐项结果

| 编号 | 修复后的行为 | 验收 |
| --- | --- | --- |
| 1 | 文件上下文直接展示文件名；点击名称打开文件选择，不再重复显示“选择文件”。独立的小箭头保留外部应用打开菜单。 | 浏览器点击文件名并验证选取结果，通过。 |
| 2 | 输入框上方的上下文控件统一垂直居中。 | 浏览器测量控件位置，通过；截图检查通过。 |
| 3 | 侧栏新增项目只登记项目，不修改正在查看的会话及其项目；从输入框明确选择其他项目时，已有消息的会话保持原项目，并创建新会话。 | 浏览器及状态层回归通过，包含执行中的会话。 |
| 4 | 模型目录增加五分钟缓存、并发请求合并及已安装 Agent 的后台预读取；切换时先复用目录，CLI 默认选项保持可用。原生发现流程限制总等待时间并取消超时进程。 | 浏览器切换、缓存复用及请求计数通过；单元测试验证命令、环境、工作目录隔离与失败重试。 |
| 5 | 不支持思考深度的 Agent/模型直接显示模型列表；支持的 Codex 模型才显示对应深度控件。 | 浏览器点击、模型切换与既有模型控件回归通过。 |
| 6 | 执行输出自动跟随末尾；用户上滚后停止跟随；输入框上方中央显示返回最新消息按钮，执行时为动态加载效果，悬停后为下箭头，点击恢复跟随。 | 浏览器实际滚动、持续追加输出、悬停与点击测试通过。 |
| 7 | 移除不可用的剩余额度查询与“未提供”卡片；仅保留 CLI 实际返回的用量记录，没有记录时隐藏入口。 | 无额度请求、已知 token/费用、空状态隐藏、删除会话后账本保留及迟到用量更新均通过。 |
| 8 | 隐藏助手回答中的 Cursor 自动模型路由提示，保留实际回答与用户输入原文。 | 浏览器输出检查通过。 |
| 9 | 浮窗工具项打开右侧“执行记录”，定位并展开该条调用，显示命令、结果与历史；与独立交互终端分开。 | 浏览器及真实 Tauri IPC 测试均验证准确定位和输出展示。 |
| 10 | 编辑器不再每次输入都把自身 Markdown 重新写回；左右移动光标不修改文本、不生成异常字符。 | Chrome 与实际 macOS WebKit 的重复光标事件测试通过。 |
| 11 | 执行前后采集真实 Git 状态，回答下方展示文件变更、增删行；点击文件直接联动右侧列表与代码差异。兼容项目子目录和容器内的独立 Git 项目。 | 浏览器界面联动、真实临时 Git 仓库写入、原生差异读取及路径回归通过。 |
| 12 | 禁用自动 Markdown 输入规则，保留用户输入的字面内容，输入 `1. ` 不再变为列表后被同步逻辑清空。 | Chrome 与实际 macOS WebKit 输入测试通过。 |
| 13 | 按用户消息边界保留助手输出分段；新消息之后的输出不会合并到新消息之前。移除旧的 250 块截断，避免早期输出消失。 | 浏览器、原生实时引导及状态层测试通过，包括引导 RPC 返回前已收到输出的时序。 |
| 14 | 执行中普通消息进入持久化等待队列，正常完成后按顺序接续；支持“立即发送”和移除。目标模式补充直接作为引导。Codex 优先实时引导，其余情况中断并恢复会话继续。 | 浏览器、原生 Codex 引导、原生 ACP 中断恢复及状态层 FIFO 测试通过。失败或手动停止后保留待执行消息。 |
| 15 | 输入法组合输入期间不做外部内容重写，避免中文输入切换英文后字母被空格拆开。 | Chrome 与实际 macOS WebKit 的组合输入事件及连续英文内容检查通过。 |

## 主要实现边界

- `RichEditor.tsx` 负责输入规则、自身更新去重和输入法组合状态，避免把游标与输入法修复散落到全局键盘拦截。
- `agent-models.ts` 负责模型发现缓存及请求合并，`ModelPicker.tsx` 根据实际能力选择交互方式。
- `use-conversation-scroll.ts` 负责自动跟随与用户滚动状态。
- `tool-navigation.ts` 与 `ToolHistory.tsx` 负责调用记录选择和呈现，不再把历史命令误导向一个没有记录的交互终端。
- `store.ts` 负责用户消息队列及发送生命周期；`hub-runtime.ts` 负责输出分段和执行事件归并。实时引导先预留用户消息位置，避免原生事件先于 RPC 响应到达而产生乱序。
- 原生 `git_changes` 负责 Git 路径、状态及行数读取；文件工作台复用同一差异打开入口。

## 实际运行的验证

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| `npm run check` | 全工作区检查通过 | `work/conversation-fixes-workspace-check.log` |
| `npm test` | 155 项通过，1 项跳过，0 失败；其中桌面端 17 个测试文件、110 项通过 | `work/conversation-fixes-workspace-tests.log` |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | 80 项通过，6 项忽略，0 失败 | `work/conversation-fixes-native-tests.log` |
| `node scripts/verify-conversation-fixes.mjs` | 15 项逐项验收通过，无页面异常 | `work/conversation-fixes-browser.json` |
| `node scripts/verify-conversation-native.mjs` | 实际 Tauri 构建并启动，macOS WebKit、原生进程协议及真实 Git 差异通过 | `work/conversation-fixes-native.json`、`work/conversation-fixes-native-ui.log` |
| `node scripts/verify-experience-controls.mjs` | 思考深度控件、窄屏、Git/worktree、MCP 授权及目录引用回归通过 | `work/conversation-fixes-controls-regression.log` |
| `node scripts/verify-workbench-ui.mjs` | 文件工作台、文档预览、主题、消息编辑、任务布局、插件市场及更新入口回归通过 | `work/conversation-fixes-workbench-regression.log` |
| `node scripts/verify-agent-usage.mjs` | 仅已知用量展示、无额度请求、账本保留与响应式布局通过 | `work/conversation-fixes-usage-regression.log` |

截图：

- `work/deploy/screenshots/conversation-tools-fixed.png`：具体工具记录、命令及输出。
- `work/deploy/screenshots/conversation-changes-fixed.png`：回答中的文件摘要与右侧差异联动。
- `work/deploy/screenshots/conversation-input-fixed.png`：输入、队列及消息界面。

## 验证范围说明

浏览器验收运行真实生产前端组件，模型目录、文件选择及 Agent 事件在原生边界使用可重复的测试数据。原生验收实际启动本机 Tauri/WebKit 客户端，使用 JavaScript 测试进程通过真实原生管道实现 Codex/ACP 协议交互，并在真实临时 Git 仓库执行文件改动；没有调用付费模型。

输入法测试覆盖真实 WebKit 上的组合输入事件及文本同步，不等同于所有第三方输入法的人工实机测试。Windows 实机未在本轮执行。跳过项为需要额外服务或显式外部环境的既有测试，未记为通过。

Git 增删行按相对 HEAD 的当前差异展示；本轮变更文件由执行前后指纹比较筛选，行数不是每一轮的独立净增量。容器目录中的嵌套仓库发现深度为三层。

本地原生验收产物是专用 QA 应用，未作为正式客户端安装包发布；后续正式发布需要重新构建并验证签名及更新清单。
