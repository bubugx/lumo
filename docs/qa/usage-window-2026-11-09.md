# 用量与额度窗口验收

实际安装客户端的 CUA 检查发现：Codex 当前账号查询返回“不提供订阅额度”时，历史空 bucket 仍展示额度标题及旧查询时间。此次修复将有效额度窗口作为显示依据，过滤空对象、缺失或非法百分比；真实 0% 和 100% 保留。只包含上下文占用、没有实际账单用量的其他 Agent 不再创建空消耗卡片。安装的 Codex/Claude 账号仍可以手动查询，打开面板不会自动请求上游。

查询暂时失败时保留有日期的历史实测窗口并同时显示错误；上游明确返回没有有效窗口时清除历史窗口并说明原因。没有用 API Key 推算余额，也没有把上下文剩余比例当作账号额度。

`scripts/verify-agent-usage.mjs` 已更新为当前生产 `UsageViewer` 和 store，使用 Chrome 与受控额度 IPC。结果 `work/agent-install-research/usage-viewer-current-result.json`（`2026-11-08T20:19:33.787Z`）通过，覆盖账单计数、完成后补报、删除会话保留账本、有效窗口、临时失败、不可用清除、手动查询、浅深色、393px 窄屏和 Escape 关闭。已实际查看最终截图 `work/deploy/screenshots/usage-393-light.png`，布局正常，无重复弹窗。

桌面类型检查、34 份文件共 201 项测试通过；工作区检查、测试及生产构建通过，日志 `work/agent-install-research/usage-refresh-workspace-{check,tests,build}.log`。服务端 Redis 环境用例仍按其原条件跳过。本机真实 Codex 登录没有提供正向额度窗口；窗口数值测试是受控数据，不能视为真实订阅账号的验收。

当前已安装的 0.1.16 包包含右侧协作工作流，但早于本次额度显示修复；本记录不表示修复后客户端已重新安装或公共发布。

后续安装验收已完成：修复后的 macOS ARM64 0.1.16 生产包已备份后装到 `/Applications/Lumo.app`，可执行文件与构建产物摘要一致，原有 4 个会话保留。CUA 实际打开用量弹窗确认旧空额度区消失，再手动查询真实 Codex 默认账号，正确显示“当前登录方式不提供账号额度”的具体说明，仍未显示空窗口或虚构余额。结果 `work/agent-install-research/usage-refresh-local-install-result.json`，`actualUiVerified: true`。公共更新源、网站服务器与 npm 本轮未发布。
