# Provider 账号实例隔离验收

日期：2026-11-07。范围为内置 Codex 和 Claude Code 的独立账号管理。尚未替换用户安装或公开发布。

## 实现与兼容

Provider CLI 配置与账号是两个实体。`Snapshot.providerInstances` 只保存账号的 UUID、显示名、Agent 引用和创建时间；会话和团队角色引用实例。模型 API Key 继续由既有本机凭据仓库管理，账号令牌不进入工作区 JSON 或移动快照。移除实例保留本机账号数据，已有引用明确要求重新选择，不暗中回退到默认账号。

默认实例沿用已有隔离目录与外部 CLI 登录同步。命名实例使用 `agent-state/instances/<UUID>/<protocol>`，不导入默认账号凭据、不随外部 CLI 再次登录覆盖。UUID 和协议在原生层校验。启动时移除继承的 API Key / OAuth 令牌变量，再设置实例目录；用户显式选择的模型配置随后按原适配器接入。

账号管理支持新增、重命名、登录检查和移除。登录通过宿主直接拉起官方 CLI 的 `codex login` / `claude auth login`，参数和环境分别传递，不拼接 shell。登录 PTY 在客户端弹窗中显示，关闭弹窗会关闭登录终端。执行中的账号禁止重新登录；登录未结束时禁止启动该实例任务。重新登录会清理该实例的模型缓存和恢复标识，其他实例与默认实例保留。

模型目录缓存、原生会话键、用量记录和订阅额度均带实例身份，即使 CLI 返回相同 thread ID 也不会串用。移动端只收到实例 ID、名称和 Provider 引用，可在新会话选择现有实例；远程请求校验账号归属后才创建会话，不传配置目录或凭据。团队角色也可分别选择账号。

目前只对内置 Codex / Claude Code 显示独立账号入口。其他 CLI 的凭据目录语义未经验证，仍使用默认配置；不将协议相似等同于账号隔离已支持。

## 已完成验证

- 原生 WebKit 界面实际新增两个实例、重命名、通过直接 PTY 登录和检查登录状态。
- 本地协议夹具分别返回两个账号的模型目录，并实际拉起子进程执行任务；文件日志证明执行目录属于对应实例。
- 故意让两个账号都返回 `shared-thread`，验证恢复键与用量仍分开，并保留默认账号原恢复键。
- 活跃任务中重新登录被原生层拒绝；关闭已退出登录终端可安全重复执行，未修改外部默认账号的哨兵文件。
- 账号列表及当前会话选择通过真实 `save_state` / `load_state` 保留。
- 本机实际安装的 Codex 和 Claude Code 在新空白实例中均返回 `login_required`，未继承宿主 API Key 或默认账号认证。
- TS 测试覆盖无效/跨 Provider 引用拒绝、重登录仅失效当前账号、用量与目录隔离、登录切换期间旧请求不得污染新缓存、移动请求验证。
- Rust 测试覆盖独立目录、拒绝路径穿越/不支持的协议、不导入或同步其他账号、继承认证变量清理、直接登录参数及默认目录兼容。

证据：`scripts/verify-provider-instances-native.mjs`、`apps/desktop/tests/fixtures/account-peer.mjs`、`work/agent-install-research/provider-instances-native-result.json`、`provider-instances-native.log`、`provider-instances-frontend-tests.log`、`provider-instances-rust-tests.log`、`provider-instances-workspace-{check,tests,build}.log`。

## 验证边界与后续

原生双账号的正向登录/模型任务使用本地协议夹具和合成凭据，无上游模型消费。真实 CLI 验证的是空白实例未继承认证；本轮未使用两个真实订阅账号完成 OAuth 登录，因此不能宣称跨两个真实订阅账号的模型权限和额度正向查询已实测。移动端已接入选择与远程契约验证，本轮不等于 Android/iOS 原生全链路验收。

账号改动后的完整回归：桌面 22 个文件 149 项通过，Rust 140 项通过 / 13 项忽略；macOS 原生恢复、执行浮窗均通过，见 `provider-instances-{frontend-tests,rust-tests,recovery-native,execution-float-native}.log`。账号管理弹窗在独立 `Lumo Accounts QA.app` 中完成了截图检查和“检查登录”的实际点击验证，反馈明确且没有溢出。

随后接入的连接池另见 `connection-pool-2026-11-07.md`。宿主编排、安全检查点、托管平台工作台和外部 OAuth MCP 继续按整体实施表推进；不能因账号和连接复用已经接入，就声称解决全部启动等待。
