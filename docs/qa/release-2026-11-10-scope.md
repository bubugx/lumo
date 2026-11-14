# 0.1.16 最终交付范围核对

> 发布状态补充（2026-11-10）：0.1.16 整站、服务端、桌面签名更新及 Android 0.1.11 已正式发布，设计稿 0.1.3 已公开到 npm 并同步官方目录。完整凭据见 `work/deploy/release-20261110-published.json`、`release-20261110-site-smoke.json` 和 `release-20261110-figma-npm.json`。下文保留阶段性记录；后续角色关系图改造以 0.1.17 独立验收记录为准。


此页汇总最终构建的能力与证据，历史过程记录继续保留。客户端已按用户最新要求独立发布：桌面 0.1.16、Android 0.1.11 的下载清单、安装包及桌面签名更新接口均已通过公网验收，记录为 `work/deploy/release-20261110-client-published.json`。npm 身份及发布验证已完成，整站/服务端已正式切换，整批部署成功记录为 `work/deploy/release-20261110-published.json` 为准。

| 能力 | 最终实现及验收入口 | 适用范围或限制 |
| --- | --- | --- |
| Agent 启动与自定义模型 | [适配器](provider-adapters-2026-11-07.md)、[连接复用](connection-pool-2026-11-07.md) | 冷热计时采用真实 CLI 与本机模型服务，不能视为互联网推理延迟承诺 |
| 宿主持久执行、队列、目标与循环 | [宿主执行](host-execution-2026-11-07.md)、[队列](host-queue-2026-11-07.md)、[崩溃恢复](host-recovery-2026-11-07.md) | 持久回执、出站日志、恢复及停止按宿主状态协调 |
| 多角色调度及右侧工作流 | [群聊验收](gstack-team-2026-11-08.md)、[工作流](team-workflow-2026-11-08.md)、[角色目录](../role-catalog.md) | 内置 52 个中文角色；独立第二评审与隔离 worktree lane 仍为后续建议 |
| 执行浮层、来源及工具镜像 | [浮层验收](execution-overlays-2026-11-07.md) | 小窗口默认收起，用户仍可手动打开 |
| 检查点与原生上下文恢复 | [恢复协调器](restore-coordinator-2026-11-08.md)、[上下文](restore-native-context-2026-11-08.md) | Windows 公开恢复保持关闭；不支持精确分支的模式明确拒绝 |
| 多账号与真实用量 | [账号隔离](provider-instances-2026-11-07.md)、[额度窗口](usage-window-2026-11-09.md) | 不推算未知余额；缺少两个真实订阅账号的正向额度验收 |
| 多设备控制与结果汇总 | [设备协作](device-coordination-2026-11-09.md) | 桌面原生控制端与移动 UI 已验收，目标执行器使用隔离夹具；不冒充多台物理电脑真实推理 |
| Git 托管工作台 | [读取](forge-2026-11-08.md)、[写入协议](forge-writes-2026-11-08.md) | 按用户要求暂缓真实仓库写入，保留本地验收 |
| CLI 安装生命周期 | [安装验收](cli-installation-2026-11-08.md)、[Windows 最终验收](windows-client-2026-11-10.md) | macOS/Linux 各 16 个 Agent 至少一种方式；Windows ARM64 VM 为 15 个 Agent、16 种选定方式，Kiro 官方 x64 MSI 不伪装支持 ARM64 |
| 插件安装及更新弹窗 | [弹窗验收](marketplace-dialog-2026-11-08.md) | 共用安装生命周期，保留插件与 CLI 各自权限边界 |
| 设计稿 0.1.3 | `work/figma-plugin-native.json`、`work/lumo-app-figma-0.1.3.tgz` | 打包产物原生 IPC 验收使用 Figma 接口夹具，尚无用户令牌的真实在线读取证据 |
| 官网、管理台、移动网页与客户端下载 | [最终发布验收](release-2026-11-10.md) | 公共部署、完整下载、TLS、插件目录及更新接口必须在发布后验证 |

最终桌面版本为 **0.1.16**，Android 为 **0.1.11**。本机 `/Applications/Lumo.app` 已安装最终构建，4 个原会话保留，工作区字节未变。分发包摘要见 `work/deploy/release-20261110-artifact-audit.json`，审计重新执行通过。

最终测试边界：macOS Rust 523 通过、0 失败、34 忽略；工作区桌面 225、服务端 24、设计稿 7、知识空间 2、AgentPlay 19、其查看器 361 项通过，服务端另有 1 项环境跳过。Windows 默认后端 483 通过、1 项千文件两秒性能预算失败、30 忽略；官方原生 Git 入口专项通过不能替代该默认环境失败。Android 尚无物理设备运行验收。不能将这些未覆盖项描述为全平台全部测试无误。

正式发布使用 `work/deploy/release-20261110-publish.mjs`：源码与产物审计、更新签名、npm 清单一致性、工作区检查/测试、站点构建与服务器切换、下载发布、真实公网完整验收、客户端更新源发布。npm 插件发布成功前不绕过预检切换服务。
