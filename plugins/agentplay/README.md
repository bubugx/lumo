# 执行分析

Lumo 的执行轨迹回放与分析插件。采用 JavaScript Web Worker 分析，使用客户端内置的隔离页面展示；无需安装任何额外语言或运行环境，不启动本地服务、不下载解释器。

默认读取 **Lumo 会话**，保留会话名称与标识。新任务使用客户端记录的执行元数据，旧任务使用脱敏会话快照补充，并标注时间近似。工具自身历史需在“会话来源”中主动选择。

支持执行时间线、文件访问图、工具错误与重试、任务分段、用量统计、运行健康分析、配置修复预览、撤销和手动触发的自动调优。未上报的 token、请求数及费用保持未知，不能据此推断账号剩余额度。支持导入与导出 `agentplay/v1` JSON / gzip 文件。

## 授权与数据

- `execution.read`：读取脱敏的 Lumo 会话目录及执行元数据。
- `execution.history`：仅在选择工具历史来源时扫描受限的历史目录。
- `execution.projects`：只允许访问已登记项目中的约定与配置文件，且必须单独授权项目。
- `storage`：在插件私有空间保存设置、修复备份与操作记录。

分析在本机完成，沙箱禁止外部网络访问。文件路径可选择相对路径、隐藏文件名或哈希模式；原始提示词、模型回答、思考正文、工具输出与完整命令参数不进入执行图。修复必须先预览，写入前核对文件哈希；撤销保留区块之外的后续修改。自动调优仅处理已授权且启用的项目。

## 开发

```sh
pnpm --filter @lumo-app/agentplay run build
npm test -w @lumo-app/agentplay
npm --prefix plugins/agentplay/viewer test
```

源码位于 `engine/`（解析、建图、统计、规则、修复）、`browser/`（Worker 与宿主桥接）和 `viewer/`（界面）。发布包只包含构建后的 JavaScript、HTML 与许可证。

基于 Apache-2.0 授权的 AgentPlay 0.2.6 界面与数据契约重新实现，固定来源见 `UPSTREAM.json`；完整许可见 `LICENSE`、`NOTICE` 和 `THIRD_PARTY_NOTICES.md`。
