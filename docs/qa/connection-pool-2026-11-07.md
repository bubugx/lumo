# 同会话 CLI 连接复用验收

日期：2026-11-07。当前接入 Codex 与 Claude Code。ACP / ZCode 保持按轮次启动；没有把未经验证的多轮协议自动放入池中。尚未替换用户安装或公开发布。

## 生命周期与身份

`engine::Connection` 持有 CLI 进程、stdio、请求编号、初始化响应、模型网关及本地浏览器/终端 MCP 通道。`Process` 保留不可变的单轮请求、审批、取消、事件发布与恢复回执；新一轮创建新的 `Process`，不修改上一轮的请求或将事件写回上一轮。

`provider_connections` 只保存成功完成的空闲连接，最多 4 个，空闲 120 秒到期。每次释放有独立代次，上一轮的超时回调不会误清除后来重新释放的连接。正在执行、被取消、出错、进程退出、仍有待决 RPC 或审批的连接不进入池。

复用须匹配会话、Agent、账号、工作目录、模型配置和密钥摘要、权限、思考深度、指令、MCP 配置、宿主目录、启动参数、PATH 和配置文件摘要，并要求请求的恢复线程 ID 与空闲连接一致。账号重新登录、明确重新检测或配置变化使连接失效；代次校验还阻止失效前启动的任务在之后把旧连接重新放入池。配置/凭据内容不写入连接日志。

Claude 会在启动时写入首次使用、迁移和使用计数。指纹只排除已确认的运行记账字段，未知配置字段、MCP、权限及凭据变更仍会使连接失效。CLI 自身凭据服务中不可通过文件观察的认证变化，可通过客户端重新检测立即使旧连接失效。

本地 MCP capability 随连接保留，执行期间绑定当前运行；空闲时解绑并返回 HTTP 410。HTTP 请求在完整派发期间持有当前绑定，重新绑定会等待上一请求结束，不能把正在处理的旧工具操作转成新任务的审批权限。模型网关也随连接保留，不再每轮重建本地监听。

## 已完成验证

- 生命周期协议夹具验证 Codex / Claude 同进程多轮；新一轮事件使用新的 run ID；旧完成通知不会结束下一轮。
- 原生 WebKit 中使用实际 Tauri 调用、SQLite 回执和 CLI 子进程，验证同进程复用、权限变更重建、错误/崩溃/取消后重建；两轮均通过真实的本地 MCP 通道查询托管终端，空闲请求被拒绝。
- 原生测试实际等待 122 秒，确认到期后启动新的连接且旧 PID 已退出；Rust 测试验证第 5 个空闲连接淘汰最旧连接、同线程跨账号不复用、失效一个账号不影响另一个账号，以及失效前的活跃任务不能在之后释放旧连接。
- 实际安装的 Codex 与 Claude Code 均连接本机模拟 OpenAI 服务，真实执行两轮并保留相同 PID；第二轮保留上一轮模型上下文。

| 实际 CLI + 本机模拟模型 | 冷启动会话就绪 | 复用会话就绪 | 冷启动首输出 | 复用首输出 |
| --- | ---: | ---: | ---: | ---: |
| Codex | 99 ms | 0 ms | 139 ms | 26 ms |
| Claude Code | 253 ms | 11 ms | 293 ms | 25 ms |

以上是一次本地对照的实测，不代表上游模型推理和互联网等待会缩短到这些数值，也不能据此宣称所有 Agent 的 8–9 秒等待都已解决。源码保留独立的冷/热启动测试，后续可以在相同模型、网络和工具配置下继续对照。

证据：`scripts/verify-connection-pool-native.mjs`、`apps/desktop/tests/fixtures/connection-peer.mjs`、`connection-pool-native-result.json`、`connection-pool-native.log`、`connection-pool-lifecycle.log`、`connection-pool-real-clis.log`、`connection-pool-real-timings.json`，均位于 `work/agent-install-research/`（脚本与夹具除外）。

收尾回归：Rust 全量 144 项通过、14 项忽略，另行显式运行上述真实 CLI 冷热对照通过。恢复、执行浮层和账号管理的原生回归均通过，见 `connection-pool-{recovery,execution-float,accounts}-native.log`。整工作区 `pnpm check`、`pnpm test`、`pnpm build` 全部通过，日志为 `connection-pool-workspace-{check,tests,build}.log`。其中桌面 22 个测试文件、149 项通过；服务端保留 1 项需要 Redis 多实例环境的跳过测试，构建保留已有大资源包提示，不计为全部平台和全部环境已经验收。

## 后续范围

连接复用不等于宿主队列/目标/循环/团队编排完成，也不等于文件检查点或 Provider 上下文回退。整个目标继续以 `docs/host-runtime-plan-2026-11-07.md` 的实施表为准。

## 2026-11-09 安装更新失效与原生复验

CLI 安装成功后按 Agent 使全部独立账号的空闲连接失效，系统包变更在开始前也先失效。Agent 级代次与账号级代次共同进入连接身份，旧活动进程结束后不能重新进入更新后的池。单测确认默认账号、命名账号同时失效且其他 Agent 不受影响。该机制不依赖可执行路径变化，可覆盖 Homebrew 原路径升级。

在此改动后串行完整 Rust **451 项通过、27 项显式忽略、0 失败**，文档测试通过；随后原生 macOS WebKit / 实际 IPC / CLI 协议子进程复验通过，实际等待 122 秒后确认旧 PID 已退出。复用同进程、轮次事件隔离、权限变化重建、失败/崩溃/取消后回收、空闲 capability 拒绝、Git 工作区和原生上下文登记均通过。结果 `work/agent-install-research/connection-pool-native-result.json`，时间 `2026-11-08T17:25:29.681Z`；日志 `homebrew-connection-pool-native-final.log`。该复验使用受控协议子进程，不是重新测量真实互联网模型延迟，也未替换用户安装。
