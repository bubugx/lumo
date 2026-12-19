# @lumo 能力指南验收

> 2026-12-18 更新：`@lumo` 现为统一管家入口，普通单人项目会话可以按本轮用户目标直接执行或派发任务，省略项目选择时继承当前项目；`lumo_guide` 仍是按需查询的只读能力工具。以下正文保留早期咨询模式的验收背景；夹具和脚本已同步新入口名称与意图边界。

主会话和侧边会话输入 `@lumo`，在建议菜单中选择 **lumo · 能力指南**，再填写具体问题。例如：

> @lumo 我想把产品需求整理成界面原型，再开发网页并验收。在 Lumo 内可以怎么做？

引用会作为 `lumo:guide` 保存在消息中。普通会话、团队和持续任务的准备链路会将能力咨询说明传给 Agent。用户消息正文保持原样；指南说明不作为可见聊天内容重复插入。

Agent 通过现有按需工具入口查询：

1. `tools_search({query:"lumo"})`
2. `tools_load({module:"lumo",tools:["lumo_guide"]})`
3. `tools_read({module:"lumo",tool:"lumo_guide",arguments:{question:"具体需求"}})`

指南按问题推荐设计、网页开发与验收、需求与团队、工作流与计划、知识与记忆、办公文件、本机应用及插件扩展等场景。能力目录来自当前工具连接，区分可发现的工具、仍需引用的插件资源和当前连接未提供的模块。客户端配置步骤单独说明，不能假定存在未提供的设置或部署工具。

`lumo_guide` 是只读工具，没有执行或写入参数。`@lumo` 请求能力咨询，不自动授予创建、修改、任务派发或执行权限。原有会话、插件和系统授权仍由实际工具校验。

## 自动化验证

- 前端：`lumo-guide`、`single-turn-preparation`、`store`、`resource-scan` 四组共 96 项测试通过。
- 原生：工具目录 10 项、单轮准备 15 项、团队调度 48 项，共 73 项测试通过。
- 桌面 TypeScript、相关文件 ESLint 和 Prettier 检查通过。
- 工作区依赖与架构检查通过；Impeccable 对改动的三个组件未报告问题。
- 原生 UI 全链路：4 项场景全部通过，`work/qa/lumo-guide/result.json` 记录 `passed: true` 和两次真实 MCP 指南查询。

原生界面验证覆盖主会话键盘选择、侧边会话鼠标选择、引用和回答的持久化、主侧会话隔离，以及 1050×700 深色窗口的菜单边界和 Escape 关闭行为。另通过原生计算机工具检查实际截图，并手动输入 `@lumo`、按回车确认选择只插入引用、保留草稿。

原生验收脚本：`node scripts/verify-lumo-guide.mjs`。脚本启动隔离的 macOS Tauri 客户端，使用真实编辑器、store、原生消息准备、Codex 协议适配器和 stdio MCP。模型输出由确定性协议端提供；该协议端实际查询本地能力指南，检查当前连接的 browser、terminal 以及未启用的 Design 状态，不模拟指南内容。

## 真实 Agent 验证

另外使用当前用户配置的 Codex CLI 模型和服务商，在只读隔离会话中询问“需求 → 原型 → 网页 → 验收”的方案。Agent 自行完成上述三个工具调用，返回具体能力组合、用户操作、前置条件、Agent 步骤和验收方式。测试只接入指南，因此它明确说明业务工具尚未在当前连接中发现，没有虚构插件或执行结果。

- 三次 MCP 调用全部成功，没有命令执行或文件修改。
- 回答：`work/qa/lumo-guide/real-agent-answer.md`
- 调用事件：`work/qa/lumo-guide/real-agent-events.jsonl`
- 验证结果：`work/qa/lumo-guide/real-agent-result.json`

本次原生界面验收在 macOS 上运行；没有进行 Windows/Linux 界面的实际启动验收。
