# 0.1.28 需求空间与统一插件存储验收

## 存储结构

客户端数据库为 `~/.lumo/host-runtime/host.sqlite`，沿用宿主数据库身份，避免使现有任务检查点失效。宿主、设计、知识索引、记忆、需求、插件工具任务和插件私有记录使用各自领域表；插件记录以宿主确认的插件 ID 和集合隔离。应用配置及会话 JSON 投影、导入原文件、导出物、附件、缓存仍以文件保存，数据库中的记录与它们关联。凭据继续由系统钥匙串管理，不迁入通用插件数据表。

`storage` 能力包括 get/set/delete/list/batch/stats，支持命名集合和分页。事务批量操作上限 100 项，单条 JSON 上限 1 MiB，每插件通用记录配额 8 MiB；领域数据另有约束。插件无法使用任意 SQL 或跨插件存取。原有插件无需更改 get/set 调用即可转向主数据库。

旧 SQLite 先通过 SQLite online backup 生成包含 WAL 的一致快照，再原子导入。旧 JSON 同样一次性原子导入。迁移回执防止重复导入和删除后旧数据复活；源文件保留，SQLite 快照位于 storage-backups。升级后继续运行旧客户端会写旧库，因此回退版本不等于自动反向迁移。

## 已完成验收

- 全部原生测试：585 passed、0 failed、36 ignored（ignored 为显式执行的环境/集成验收入口）。
- 存储专项：5 项，包括集合/插件隔离、批量失败回滚、JSON 一次迁移、WAL 内容迁移、SQLite 迁移失败重试，以及各领域与真实 HostStore 共用主库。
- 本机旧数据迁移演练：14 张旧表、76 条记录、5 项插件设置，条数与内容摘要一致；integrity_check 和 foreign_key_check 通过。演练副本验收后删除。
- 本机真实升级：0.1.28 已安装，12 个会话的消息保留；只读在线快照复核实际迁移后的主库，14 张表和 5 项设置内容一致。
- pnpm check 与 pnpm test 通过。桌面/AgentPlay viewer 各 361 项、服务端 25 passed/1 skipped、Figma 23、知识空间 4、需求锚点 1、AgentPlay 19、共享 Web 1。
- Chrome 中的实际 React PluginHost + 原生 SQLite/MCP：15 项完整流程，覆盖旧浏览器数据一次导入和删除后不复活、长键隔离、需求创建、富文本、中文/emoji 划词评论、回复/解决、活动、状态流转、草稿恢复、并发冲突、会话隔离、全部 10 项工具和停用拒绝；新增 52 份需求的搜索、50/2 分页、状态筛选、UI 归档/恢复和优先级保存。
- macOS 原生 Tauri/WebKit：真实插件安装、共享存储桥、集合/批量/查询/删除/统计、需求/评论/高亮与绑定通过。
- 实际 Lumo 二进制 --tools-mcp：按需发现 10 项需求工具，创建幂等与角色活动、读取、状态流转通过。
- 375/700/1000/1560 宽度的浅色/深色截图已生成，检查无水平溢出。已检查浅色宽屏及深色窄屏截图。

额外尝试的 Playwright bundled headless WebKit 进程启动未返回，已结束该测试进程；没有将此项算作通过。WebKit 的原生桥与 UI 验收使用实际 Tauri 程序完成。Windows 安装包完成交叉编译与签名验证；本轮未完成 Windows 操作系统中的运行验收。

## 可复现入口

- `scripts/verify-client-storage-migration.mjs`：在只读备份上演练；加 `LUMO_VERIFY_INSTALLED_STORAGE=1` 复核真实安装后的主库。
- `scripts/verify-requirements-plugin.mjs`：Chrome 全流程，包含真实原生数据库/MCP fixture；`LUMO_QA_HEADED=1` 可在可见浏览器中运行。
- `scripts/verify-requirements-native.mjs`：隔离的实际原生客户端/生产 IPC。
- `scripts/verify-requirements-agent-tools.mjs`：真实 Lumo 工具进程。

本地证据位于 `work/deploy/client-storage-qa/`、`requirements-qa/`、`requirements-native/` 和 `requirements-agent-tools.json`。这些本地结果不是源代码中的测试断言替代品。

## 管理台长列表补验

补验修复了长列表 flex 压缩造成的重叠：需求条目保持自然高度，仅列表区域滚动，搜索、筛选、分页与底部状态保持可见。无界面 Chrome 与可见 Chrome 均通过全部 15 项流程。真实鼠标操作覆盖右侧工具 A/B 切换后回到管理台的分页及归档恢复；最新构建另经实际 macOS Tauri/WebKit 复验。最新截图见 `work/deploy/requirements-qa/screenshots/requirements-history-light-1560.png`。

## 逐项交付核对

| 用户要求 | 实现与权威证据 | 结论 |
| --- | --- | --- |
| 创建、管理、编辑需求；历史管理台 | `plugins/requirements/src/app.jsx`；UI 真实创建和编辑，原生 SQLite 查询校验；52 文档搜索、状态过滤、50/2 分页、归档与恢复 | 通过 |
| 富文本编辑和详情阅读 | Tiptap StarterKit + Markdown；标题、多段正文、中文与 emoji 经 UI 保存后从原生接口读取；阅读页截图人工检查 | 通过 |
| 划词/划段与整体评论、角色讨论 | UI 真实 DOM Range 选区产生 UTF-16 anchor；原生保存与高亮；回复、解决、重新打开；实际 MCP 写入评审角色评论 | 通过 |
| 需求执行状态流转 | UI 草稿→待开发→开发中→测试中→已完成，并核对 4 条状态活动；原生接口只允许邻接流转与返工，要求依据 | 通过 |
| 开发、测试等处理过程与活动关联 | 评论种类包括 development/testing/review/delivery，关联 runId/artifact；UI 验证开发活动；实际 Lumo MCP 验证产品→测试角色活动 | 通过 |
| Agent 创建/编辑/管理/评论/划线/状态工具 | `lumo.plugin.json` 的 10 项方法与 `requirements.rs` 共用事务；UI fixture 覆盖全部 10 工具；真实 Lumo `--tools-mcp` 验证发现、调用与幂等 | 通过 |
| 左侧管理台和右侧按会话需求入口 | 清单同时贡献 sidebar/tool；UI 从管理台转工具、A/B 切换、绑定/解除、重新打开，确认文档隔离 | 通过 |
| 实际启动验证、UI 美观与响应式 | Chrome 可见/无界面各 15 项通过；375/700/1000/1560 浅深主题截图、无横向溢出；人工检查宽屏详情、窄屏深色和历史列表；实际 Tauri/WebKit 启动验证 | 通过 |
| 客户端统一管理插件数据库与旧数据迁移 | `client_storage.rs`；14 张表、76 条记录、5 项设置摘要一致；实际安装主库 integrity/FK、7 迁移回执、3 保留快照；UI 旧浏览器数据删除不复活 | 通过 |
| SDK 能描述实际需求工具清单 | 已补齐 requirements 的 10 个方法类型及 design.preview；将真实插件清单作为 TypeScript `satisfies PluginManifest` 编译通过，见 `work/deploy/requirements-sdk-type-check.json` | 通过 |
| 本机客户端与插件更新 | `/Applications/Lumo.app` 0.1.28；原生安装四插件；当前清单指向的不可变 release 文件 SHA 与最终构建一致；12 个会话内容保留 | 通过 |
| 客户端服务器发布 | 3 个桌面平台 0.1.28 公网下载 SHA 与自动更新 feed 均已核对，见 release-0.1.28-public-downloads-verified.json 与 signatures.log | 通过 |
| 三插件公开发布与整站部署 | npm 公共 registry 对 knowledge-studio 0.1.5、figma 0.3.2、requirements 0.1.0 仍返回 404；当前 publish 进程已以 E404 结束（账号发布验证链接到期）。整站预检依赖上述公开元数据 | **未完成：需要本人 npm 发布验证** |

最后一项未通过，因此不将本轮整体交付标记为全部完成，也未绕过整站部署的插件发布预检。SDK 的最后补充只涉及类型声明，不改变已发布客户端二进制或插件 tarball。
