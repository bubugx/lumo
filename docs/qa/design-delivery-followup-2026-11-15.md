# 群聊调度、设计交付与文件定位回归

本次处理：设计稿交付进入可选 Design 插件；需求文档可发现；负责人协调与成员并发；设计师使用可读取的交付 Skill；本地文件预览支持在文件夹中显示。

## 原因和实现

- 实际会话中存在 REQ-0002《个人记账助手网页｜首版需求与验收基线》，正文版本 1，含 11 项验收要求。问题是交付消息缺少可打开的需求空间入口。需求阶段已完成消息现在显示当前会话关联需求卡片，打开需求插件。卡片标明“会话关联需求”，不把当前版本错误地归属为历史消息生成的特定版本。
- 负责人 plan/coordinate 的 read + 空 paths 原来会与成员文件写入互斥；这些宿主管理任务只消费成员报告和元数据，现不占文件锁。同一角色仍不能并发；文件审核仍保留读写冲突规则。
- 文档/技术评审任务常声明 write + 空 paths，导致全工作区串行。宿主为这类纯文档任务分配互相独立的 artifacts/team/<团队摘要>/<任务摘要> 输出目录，并明确禁止写出目录。实现/测试未知范围仍保持独占。摘要避免角色或任务 ID 被当作路径片段。
- 成员提出建议时无需等其他成员全部结束才协调；防止重复协调任务，保留协调启动后到达的新建议和工作快照，交下一轮处理。
- 规划指引区分项目文件写入与需求/Design 插件操作，要求只对真实消费关系建立依赖，保持独立评审与验收。
- .design/.fig/.sketch 交付打开已启用的 Design 插件。面板获得当前会话指定文件的授权，禁止后台读取、跨会话获取和插件自行改路径。失效异步读取不返回旧内容。已有原生项目直接重开，其他导入创建独立项目；存在未保存编辑时拒绝切换。
- FileWorkbench 的统一文件预览标题栏、附件来源预览和 Design 交付项目提供 FolderOpen 图标，通过原生 opener 定位实际文件。工作区路径经过 within 限制；附件路径复用会话授权及托管目录检查。需求空间正文是数据库记录，不伪造磁盘文件路径。
- Design 0.3.3 内置 lumo-design-delivery Skill，参考用户提供的 web-design-engineer。采用 Design Read、核心页打磨、真实预览和方向/层级/工艺/功能/一致性复核，适配可编辑节点与版本控制。design_guidance 工具实际返回 Skill 正文；设计类角色的执行提示要求读取，已启用的相关外部 Skill 路径按权限加入，不冒称安装了上游 Skill。没有覆盖用户现有设计稿或角色自定义身份。

## 验证记录

- 前端：339 项通过；TypeScript 检查通过。
- Design 插件：23 项通过；构建通过；Skill frontmatter 校验通过（临时 Python venv，不修改全局 Python）。
- Rust 全量：610 项通过，37 项忽略；调度专项 31 项通过，文件预览/附件授权专项 4 项通过。
- 原生 Design：work/design-delivery-native/result.json。真实 macOS WebKit 打开交付、重开原项目不重复导入、后台读取完整内置 Skill、原生 Finder 定位通过。
- 群聊完整原生验收及最终安装结果见下方补充；前一次在同时进行 Rust 全量测试和多次构建时达到 180 秒超时，未将该次报告算作通过。

Skill 指导和工具可用性不等于审美自动达标。本轮没有使用真实外部模型重画用户当前项目，不能据此宣称该项目设计质量已通过真实设计师 A/B 验收；后续实际设计回合会应用这套流程。

## 最终验收和安装

- 群聊完整原生重跑通过：157 个协议执行回合，handoffMs=364，dependencyHandoffMs=266；覆盖前端重载、并发成员、依赖、安全锁、失败取消同伴、恢复、补充重排、目标、循环、进程重启、迁移和独立复核。数据来自本机协议 fixture，不代表真实模型推理延迟。
- 最终调度专项在路径摘要处理后再次验证：31 项通过。
- Design 0.3.3 使用原生 install_plugin 安装；重读最新快照后激活，保留实际工作区和会话。安装后的 entry/panel 与源码构建逐字节一致，design_guidance 已注册。见 work/design-delivery-followup/plugin-installation.json 与 work/design-delivery-installed/result.json。
- 正式客户端 0.1.32 构建并安装到 /Applications/Lumo.app，签名验证通过；备份与 SHA256 见 work/design-delivery-followup/client-installation.json。未强制重启用户正在使用的实际客户端。新的客户端代码在下一次启动时加载。
- 可安装分发包：work/design-delivery-followup/lumo-app-figma-0.3.3.tgz，包含 Skill 源文件和构建后的离线 Skill 内容。
