# Lumo 真实客户端验收记录（2026-12-11）

当前结论：**已完成部分真实客户端验收，尚未全部通过，不能视为发布验收完成。** 以下记录区分真实操作、自动化回归和未完成项目。时间使用 Asia/Shanghai。

## 环境与证据来源

- 普通 Tauri App、正式 `main.tsx` / store / IPC 入口，真实 Codex CLI，未替换模型或注册假 Agent peer。
- 隔离应用标识：`studio.lumo.qa.acceptance-20261211`；数据位于 `/Users/bubu/.lumo/instances/studio.lumo.qa.acceptance-20261211`。未覆盖 `/Applications` 中的正式应用。
- 真实项目为 `work/qa/20261211-live-acceptance/projects/active` 和 `idle` 两个一次性 Git 项目。
- GUI 操作者为主 agent，通过 CUA 操作原生 App。独立审阅者只离线审阅截图、真实落盘记录和 SHA-256，未操作 GUI。
- 证据目录：[`work/qa/20261211-live-acceptance`](../../work/qa/20261211-live-acceptance/)。原始 CUA 截图扩展名为 `.png`，字节实际为 JPEG/JFIF，保留原件，没有转换。
- 最新重建使用相同正常入口，21:07 构建成功。可执行文件 SHA-256：`9b9275d84c28dc8c13774a34a7692367a2e7c68982908caf6038e8d1467d0072`。此构建增加了真实验收发现的原生协议修复，但尚未完成 GUI 重测。

## 已完成的真实验收

| 项目 | 实际操作与观测 | 证据 |
| --- | --- | --- |
| 文件自动同步 | 文件查看器先显示 `answer = 1`；真实 Codex 修改为 2 并执行 `npm test`；未点击刷新，查看器自动显示 2，磁盘内容与结果一致 | `01-real-codex-running.png`、`02-real-file-updated.png`；run `524e6bb2-ce27-493e-918b-50e6cbb8764a` 成功 |
| 未保存草稿保护 | 在真实 Monaco 中写入未保存标记，保留值 2；真实 Codex 将磁盘改为 3；界面保留草稿和未保存状态 | `05-draft-preserved-after-real-agent-write.png`；run `4b7a0610-a664-4bbb-9d1c-38864e3e1d8e` 成功 |
| 项目排序保持 | 活跃项目开始执行时升到前面，任务结束后仍在原升序位置；持久化顺序为 `[qa-active, qa-idle]` | `01-real-codex-running.png`、`02-real-file-updated.png`、真实 `workspace.json` |
| 代码块复制 | 点击真实“复制代码”，系统粘贴到普通会话输入框；显示代码正文，不含按钮文字或 Markdown 围栏 | `03-code-copy-real-paste.png` |
| 完整回复复制 | 点击真实“复制回复”，系统粘贴到输入框，包含多段正文、链接、代码围栏和测试说明，无隐藏协议元数据 | `04-response-copy-real-paste.png`；未将截图声称为完整字节比较 |
| 会话内创建工作流 | 在会话中通过 `@需求整理` 发起，生成期间切换会话仍完成；生成后出现真实产物卡；点击进入已保存的三节点流程 | `06-workflow-generating-in-chat.png`、`07-real-workflow-artifact-open.png`、`workflow-created.json` |
| 基于原工作流更新 | 再次整理明确更新同名现有流程；真实 SQLite 中 ID 保持 `5141f004-2139-4f00-9ef5-f0b32a510a64`，节点 3→4，定义摘要变化，工作流总数仍为 1 | `08-real-workflow-updated-in-chat.png`、`workflow-updated.json` |
| 原生工具面板遮挡通知 | 打开真实 Git 原生 WebView 并扩大宽度；点击复制产生通知；通知下半部与原生内容真正重叠，文字、图标、边界完整可见，随后原生内容恢复 | `10-toast-real-native-overlap.png`；09 仅边缘接触，排除为重叠证明 |

独立离线审阅记录：[`native-ui-review.json`](../../work/qa/20261211-live-acceptance/native-ui-review.json)。这些通过项属于当时已运行的真实构建；最新原生协议修复构建还需要最终回归。

## 验收中暴露并修复的问题

1. 当前 Codex 发出 `mcpServer/elicitation/request`，原 provider 不识别，导致实际 `browser_open` 返回 `user rejected MCP tool call`，界面没有审批卡。已按现有权限模式接入严格校验的空对象确认表单，并返回当前协议的 accept/decline；不替用户回答登录、输入或验证表单。针对性测试通过，真实审批卡仍待重测。
2. Codex 原生子 Agent 的 `turn/started` 覆盖主任务轮次，子 Agent 最终文字混入主会话，主任务完成事件被过滤，导致任务一直运行。已先按 thread ID 隔离通知，保留共享审批请求处理，并过滤旧 turn。增加真实管道协议回归；最新构建真实子 Agent 仍待重测。
3. 会话整理在应用退出时没有原生 run receipt，重新启动可能遗留“正在整理”。已在初始化时恢复无 runId 的孤立整理回复为可重试的取消状态，保留请求与目标工作流 ID。恢复测试通过，真实退出/重启仍待重测。

## 未通过或未完成的真实验收

| 项目 | 当前事实与下一步 |
| --- | --- |
| Agent 浏览器整轮与全部 11 工具 | 第一轮在真实 MCP 审批处失败，网站没有控制事件，明确为失败；修复后尚未重跑。需要通过真实审批、原生 WebView、网站独立事件和完整 trace 交叉验证，不能把工具加载算作调用成功。见 `browser-tool-audit-before-rerun.json`。 |
| 内置浏览器首次自动重定向 | 独立 Chrome / WKWebView 重定向验证已通过；普通 Lumo 中由真实 Agent 打开的整轮受审批故障阻断，因此尚未完成产品内实机验收。 |
| 暂停后立即编辑重发 | 首轮停止点击发生在 60 秒命令已经结束之后，排除为有效暂停证明；后续编辑重发成功一次只能证明该次编辑路径。需要以新命名空间启动 300 秒进程，在运行期间暂停、立即编辑重发，验证旧进程退出、禁止产物未写出、重发只执行一次。 |
| 真实失败后重试 | 待在全新测试会话中临时使 QA 专用 launcher 不可用以产生真实启动失败，再恢复并通过真实重试按钮验证只执行一次。尚未执行，不可用单元测试替代。 |
| 整理中退出后恢复 | 最新孤立任务恢复修复尚待普通客户端退出/重启验收。 |
| 更新后产物二次打开 | 三节点创建产物已在插件真实打开，四节点更新已落盘且卡片完成；更新卡再次打开后的缓存刷新还待确认。 |
| 实际执行生成的工作流 | 真实生成、保存、同 ID 更新已经完成；没有把“流程保存成功”当成“所有节点实际执行成功”，节点执行仍需验收。 |

## 当前阻塞

21:15–21:22 重连最新客户端时，CUA `getApp` 多次超时并重置 kernel；对 `com.apple.finder` 的读取也同样超时。`getState` 能列出应用，QA App 进程存在，但无法读取或操作原生窗口。尝试按 bundle ID、完整应用路径、独立副本路径和重置 CUA 后重连，仍失败。没有绕过原生客户端，以 mock IPC、DOM fixture 或外部浏览器代替上述未完成项。

需恢复原生桌面控制连接后继续上述真实操作。这不是需要额外用户授权的步骤；当前结论只受实际工具连接不可用所限。

## 上下文实测

从真实 CLI rollout 和 host usage 只读交叉采集，不包含正文或凭据：

- 新会话首个模型请求：输入 17,674 tokens，其中缓存 13,312，非缓存输入 4,362。
- 同轮共 5 个模型请求，最后一次输入 19,056；累计输入 91,829，累计值不等于上下文占用。
- 下一轮真实续聊共 4 次请求，首个新请求输入 19,871，最后 20,690；最早 host usage 会先重放上一轮用量，采集器已将它与新请求分开。
- 首轮包括原生 CLI 指引、原生工具、Skill 目录、Lumo 指引与实际请求；没有相同请求的修改前实测，不能宣称整体 token 减少某个百分比。

见 [`context-live-evidence.json`](../../work/qa/20261211-live-acceptance/context-live-evidence.json) 和 [上下文分析](context-budget-2026-12-11.md)。

## 自动化回归

最终检查日志保存在 `/tmp/lumo-acceptance-final-*.log`。`pnpm check` 通过，桌面端 82 个测试文件、523 个测试通过，Rust 783 个通过、40 个忽略、0 个失败，`git diff --check` 通过。完整检查结果同时保存到 `acceptance-status.json` 的 `verification`。自动化结果补充真实验收，不将上表未完成项提升为通过。
