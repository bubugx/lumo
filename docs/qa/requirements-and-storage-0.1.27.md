# 0.1.27 需求空间与统一插件存储验收

## 存储结构

客户端数据库为 `~/.lumo/host-runtime/host.sqlite`，沿用宿主数据库身份，避免使现有任务检查点失效。宿主、设计、知识索引、记忆、需求、插件工具任务和插件私有记录使用各自领域表；插件记录以宿主确认的插件 ID 和集合隔离。应用配置及会话 JSON 投影、导入原文件、导出物、附件、缓存仍以文件保存，数据库中的记录与它们关联。凭据继续由系统钥匙串管理，不迁入通用插件数据表。

`storage` 能力包括 get/set/delete/list/batch/stats，支持命名集合和分页。事务批量操作上限 100 项，单条 JSON 上限 1 MiB，每插件通用记录配额 8 MiB；领域数据另有约束。插件无法使用任意 SQL 或跨插件存取。原有插件无需更改 get/set 调用即可转向主数据库。

旧 SQLite 先通过 SQLite online backup 生成包含 WAL 的一致快照，再原子导入。旧 JSON 同样一次性原子导入。迁移回执防止重复导入和删除后旧数据复活；源文件保留，SQLite 快照位于 storage-backups。升级后继续运行旧客户端会写旧库，因此回退版本不等于自动反向迁移。

## 已完成验收

- 全部原生测试：585 passed、0 failed、36 ignored（ignored 为显式执行的环境/集成验收入口）。
- 存储专项：5 项，包括集合/插件隔离、批量失败回滚、JSON 一次迁移、WAL 内容迁移、SQLite 迁移失败重试，以及各领域与真实 HostStore 共用主库。
- 本机旧数据迁移演练：14 张旧表、76 条记录、5 项插件设置，条数与内容摘要一致；integrity_check 和 foreign_key_check 通过。演练副本验收后删除。
- 本机真实升级：0.1.27 已安装，12 个会话的消息保留；只读在线快照复核实际迁移后的主库，14 张表和 5 项设置内容一致。
- pnpm check 与 pnpm test 通过。桌面/AgentPlay viewer 各 361 项、服务端 25 passed/1 skipped、Figma 23、知识空间 4、需求锚点 1、AgentPlay 19、共享 Web 1。
- Chrome 中的实际 React PluginHost + 原生 SQLite/MCP：13 项完整流程，覆盖需求创建、富文本、中文/emoji 划词评论、回复/解决、活动、状态流转、草稿恢复、并发冲突、会话隔离、全部 10 项工具和停用拒绝。
- macOS 原生 Tauri/WebKit：真实插件安装、共享存储桥、集合/批量/查询/删除/统计、需求/评论/高亮与绑定通过。
- 实际 Lumo 二进制 --tools-mcp：按需发现 10 项需求工具，创建幂等与角色活动、读取、状态流转通过。
- 375/700/1000/1560 宽度的浅色/深色截图已生成，检查无水平溢出。已检查浅色宽屏及深色窄屏截图。

额外尝试的 Playwright bundled headless WebKit 进程启动未返回，已结束该测试进程；没有将此项算作通过。WebKit 的原生桥与 UI 验收使用实际 Tauri 程序完成。Windows 安装包完成交叉编译与签名验证；本轮未完成 Windows 操作系统中的运行验收。

## 可复现入口

- `scripts/verify-client-storage-migration.mjs`：在只读备份上演练；加 `LUMO_VERIFY_INSTALLED_STORAGE=1` 复核真实安装后的主库。
- `scripts/verify-requirements-plugin.mjs`：Chrome 全流程，包含真实原生数据库/MCP fixture。
- `scripts/verify-requirements-native.mjs`：隔离的实际原生客户端/生产 IPC。
- `scripts/verify-requirements-agent-tools.mjs`：真实 Lumo 工具进程。

本地证据位于 `work/deploy/client-storage-qa/`、`requirements-qa/`、`requirements-native/` 和 `requirements-agent-tools.json`。这些本地结果不是源代码中的测试断言替代品。
