# t3code 与 Lumo：架构、能力及借鉴建议

当前范围修订（2026-11-09）：用户确认“外部访问”不符合日常多设备协作预期，已移除产品界面；下文 P3 表保留最初调研决策背景，不再代表要求用户配置 OAuth/HTTPS 代理。面向用户的多电脑连接、任务分派与结果汇总使用“设备与协作”，设计与验收见 [设备协作](architecture/device-coordination.md)。

调研时间：2026-11-07。t3code 参考提交 [`6577c6b6185167c0e502fa01f9e8e8f2dee6ff25`](https://github.com/pingdotgg/t3code/commit/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25)，提交时间 2026-11-06。结论来自源码和文档阅读，没有安装 t3code 执行同模型性能比赛；不能据此断言其真实运行一定更快。Lumo 比较基于当前工作区实现，公开版本为桌面 0.1.15 / 设计稿 0.1.2，本轮优化尚未公开发布。

## 判断

最值得借鉴的是执行生命周期和可靠性设计，而不是再增加一组相似界面。t3code 已有桌面、Web、iOS、Android、多种 Provider 和远程环境，不能把这些概括成 Lumo 独有能力。Lumo 现有优势集中在中文产品流程、npm 插件分发与治理、设计稿/知识库向 Agent 提供受限按需工具、跨模型 API 的宿主适配，以及已形成一体的设备配对、管理后台和自托管站点。

这些是当前实现和产品取向的差异，不等于 t3code 无法实现同类能力，也不代表 Lumo 所有 CLI 都通过了真实账号端到端验收。

## 启动调用：能借鉴什么

| 机制 | t3code 的实现证据 | Lumo 当前情况 | 建议 |
| --- | --- | --- | --- |
| Provider 边界 | Driver、能力探测和会话 Adapter 分层；[ClaudeDriver](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/apps/server/src/provider/Drivers/ClaudeDriver.ts) | 原生执行引擎已经归一化多种协议，但 `engine.rs` 仍有较多协议分支 | 渐进提取 Adapter 接口及各协议测试，保留统一生命周期、权限和取消机制 |
| 长连接会话 | Claude Adapter 保留 live query，并按权限和 MCP 配置判断复用；配置不匹配会重建 | 每轮拉起 CLI，通过 native session ID 恢复历史；不会在 Agent、权限及模型之间盲目共用进程 | 候选：同一会话的受限空闲复用；先测收益，再决定是否值得承担内存与兼容成本 |
| 模型目录缓存 | `providerStatusCache.ts` 持久化快照，检查 instance/driver 关联，不恢复已删除自定义模型；Claude 有能力缓存 | Lumo 已有前端目录缓存、请求合并及 Cursor 专用目录适配；应用重启与失败状态区分还可加强 | 后续可做磁盘快照、后台刷新、明确 stale/pending/error，而不是每次切换阻塞界面 |
| 环境隔离 | `ClaudeHome.ts` 清除宿主 Claude 会话变量，保留用户 HOME；支持独立 config directory | 已隔离 Lumo 的 CLI 历史和凭据目录；本轮补清除嵌套会话变量 | 本轮已实现并用真实 Claude CLI 验证 |
| 自定义模型 | 文档明确支持 OpenRouter、独立 Claude instance 和外部 router，并提示登录凭据冲突 | Lumo 内置宿主 API 适配，把 Chat Completions / Responses / Messages 转换为 CLI 需要的接口；不改全局 CLI 设置 | 保留内置适配优势，缓存已验证协议、复用 HTTP 连接、限制失败重试，避免每轮探测 |

不要为了“更快”关闭用户规则、绕过权限、关闭 TLS，或自动禁用全部 MCP。探测路径应轻量，真正执行仍须保留用户选择的工具和项目上下文。也不建议现在把 Rust 原生层改成 Effect/Node 全量重写；实现机制与现有技术栈并不等同。

## 能力对比

| 方向 | Lumo 当前实现 | t3code 已查证能力 | 取舍 |
| --- | --- | --- | --- |
| 执行主体 | Tauri 原生层运行 CLI、终端和本地文件工具；前端 `hub-runtime` 承担会话/目标/团队编排 | 独立环境服务拥有 CLI、文件、Git 和终端；桌面、Web、移动端通过 RPC 控制 | t3code 的服务边界更适合无人值守；Lumo 当前部署更依赖桌面进程和工作台状态 |
| 消息与恢复 | 本地会话快照、归一化事件、移动快照同步；执行跟踪 journal 只存元数据，不是完整会话事件库 | 原子提交事件、投影、命令回执与 outbox，断线按游标回放，超出保留期用快照；不保证无限历史重建 | t3code 的持久化意图及幂等设计值得优先借鉴，尤其针对重连、重复发送和消息顺序 |
| 多 Agent | 团队角色、依赖任务、目标/循环、队列和引导消息 | 多 Provider、Claude 子任务及独立线程编排；本次未逐项证明与 Lumo 群聊语义相同 | 不把“多 Provider”直接等同“团队讨论纠错”；Lumo 团队协作仍需自己的测试与职责设计 |
| 工作区安全恢复 | Git 分支、worktree、变更、diff 和文件查看；没有同等的完整会话检查点回退流程 | hidden Git refs 捕获检查点，并要求文件回滚和供应商会话回滚一致；不支持的 Provider 先拒绝 | t3code 这里的能力更完整，适合优先纳入计划 |
| 多账号 | 多 Agent 配置及模型配置；原生登录状态仍主要按协议隔离 | Provider instances，可隔离账号、配置目录、环境及自定义模型 | 值得借鉴，避免工作/私人账号与路由凭据冲突 |
| 用量和额度 | 记录 CLI 实际返回的 token/成本；无来源的剩余额度不虚构 | Claude SDK `get_usage`、流式限额窗口和恢复时间；不支持的来源明确 unavailable | 可按 Provider 增强真实额度，不应恢复统一的假“剩余 token”数字 |
| 远程使用 | 扫码、持久配对、多电脑切换、加密中继；云端不存会话正文 | 原生手机 App、远程环境、T3 Connect、LAN/Tailscale/SSH 等接入方案；用户服务模式 | 两者都有远程能力；Lumo 可优先补“桌面窗口关闭后执行仍可持续”的宿主服务 |
| 休眠 | 当前电脑休眠/退出无法执行；已有唤醒方案分析 | 后台服务也要求机器在线；macOS 文档明确要求登录并保持唤醒 | 后台服务不能当成通用唤醒方案；仍需电源策略或 LAN 常在线设备发送 WOL |
| 源码协作 | 文件/变更、项目分支和 worktree；平台发布后台与插件治理完善 | GitHub/GitLab/Forgejo/Gitea/Bitbucket/Azure DevOps 等 forge 接入，PR 关联、审查和堆叠 | t3code 的代码托管工作流更完整；可先做 GitHub/GitLab，避免一次覆盖全部平台 |
| 对外工具 | 插件向受限 Agent 会话提供 Figma 节点、预览、标注和知识检索等 MCP 工具 | 外部 Claude/Codex/ChatGPT 可通过 OAuth MCP 读取项目、启动和跟进线程 | 可把 Lumo 作为外部 Agent 的任务控制中心；这会扩大授权面，应单独设计权限和审计 |
| 插件与中文工作流 | npm 包、权限声明、沙箱、审核、下载校验，中文 Figma/知识空间/AgentPlay | 有 Provider 扩展、MCP Apps 和丰富内建功能；本轮未看到同等的 npm 插件审核分发闭环 | Lumo 可以继续围绕可安装的中文插件形成产品差异 |
| 平台 | 当前已发布 macOS、Windows x64、Android、移动 Web；iOS 使用网页 | README 提供 macOS/Windows/Linux、iOS/Android App 链接 | t3code 的公开平台覆盖更广；不要声称 Lumo 已有 iOS 原生分发或 Linux 公开支持 |

## 供决策的新增能力

以下 P1–P3 已获用户整体授权并正在逐项实现。表中的工作量保留为最初评估，不是交付日期；不能把某个阶段通过解释为全部能力已经发布。群聊阶段与角色可视化见 [gstack 改进及取舍](gstack-team-review-2026-11-08.md)，代码托管读写见 [写操作验收](qa/forge-writes-2026-11-08.md)，外部访问的当前边界见 [OAuth MCP 设计](control-mcp-design-2026-11-08.md)。跨平台、账号权限和签名环境仍需对应的真实证据。

| 优先级 | 能力 | 用户可感知收益 | 实施规模与边界 |
| --- | --- | --- | --- |
| P1 | 执行状态下沉宿主 + 持久命令回执 | 重连不重复执行；切换/关闭界面不打断队列；消息顺序更可靠 | 大，约 2–4 周；要迁移前端编排、持久化状态、协议版本与移动恢复，并测试进程崩溃 |
| P1 | 安全检查点与任务回退 | 在某一轮回到修改前的状态，同时处理 Agent 上下文 | 中大，约 1–2 周；要保护用户未提交修改、区分可回滚 CLI，不支持时拒绝，不能仅 `git reset` |
| P1 | Provider 多账号实例 | 工作/私人/自定义模型各自独立，明确账号、模型和登录错误 | 中，约 4–7 天；需要缓存键、会话恢复键和凭据目录迁移，禁止跨账号复用 |
| P2 | 同会话 CLI 空闲保活 | 减少下一轮重复启动和 MCP 握手 | 中大，约 4–8 天；权限、cwd、模型、凭据或 MCP 变化时重建；有超时、容量、退出回收；本轮实测初始化仅约 0.2 秒，因此不能承诺省下 8 秒 |
| P2 | GitHub/GitLab PR 工作台 | 在线程内查看 PR、CI、评审意见及关联变更 | 中大，约 1–2 周；先读取/审查，合并和发布保留明确操作；不必先做全平台 forge |
| P2 | 真实订阅额度窗口 | 显示供应商提供的百分比和恢复时间，辅助分配任务 | 中，约 3–6 天起；先 Claude/Codex，API Key 或无额度接口的来源只显示使用量和 unavailable |
| P3 | 外部 Agent 控制 Lumo 的 OAuth MCP | 终端 Agent 或 ChatGPT 读取授权项目并委派 Lumo 任务 | 大，约 1–2 周起；区分只读、创建、执行、文件访问权限，增加撤销和命令审计 |

推荐顺序：先保证本轮启动/错误处理和 Figma 请求修复可用，再选“持久化执行 + 检查点 + 多账号”作为下一阶段。若核心诉求只是减少首条输出等待，先看分段计时；供应商推理耗时无法靠进程复用消除。

## 主要依据

- [架构与所有权、事件/outbox、检查点](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/docs/internals/overview.md)
- [后台服务及平台限制](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/docs/user/background-service.md)
- [远程访问](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/docs/user/remote-access.md)
- [外部 Agent MCP](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/docs/user/outside-agents.md)
- [Claude 配置、路由与用量窗口](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/docs/user/providers-claude.md)
- [源码托管集成](https://github.com/pingdotgg/t3code/blob/6577c6b6185167c0e502fa01f9e8e8f2dee6ff25/docs/user/source-control.md)

本地阅读副本在 `work/reference/t3code/`。Lumo 当前边界见 `docs/platform-architecture.md`、`apps/desktop/src/lib/hub-runtime.ts`、`apps/desktop/src-tauri/src/engine.rs`、`model_gateway.rs`、`execution_trace.rs` 及 `plugin_tools.rs`。
