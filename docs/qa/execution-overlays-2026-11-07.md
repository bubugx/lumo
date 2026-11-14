# 执行概览与工具镜像验收

验收日期：2026-11-07。范围是桌面客户端的执行概览、后台进程、来源预览、工具镜像与输入框上方的变更摘要。

## 已实现的交互

- 顶部开关仅控制执行概览，偏好随客户端状态保存。概览包含输出文件、当前会话的实际后台进程，以及用户发送的图片和文件。
- 输出文件可定位到右侧文件与变更查看器；创建菜单向当前草稿追加文档、表格、演示文稿或网站任务，并引用匹配的可用资源。保留已有草稿，由用户发送任务。
- 后台进程打开同一 PTY 的实时终端；来源通过会话和附件 ID 读取原文件，并提供来源列表与搜索。
- 收起工具面板后，终端、已有网页和插件使用原标签页与原实例显示镜像。点击镜像恢复工具面板，恢复过程不新增标签页、不重新启动终端、不创建第二个插件 iframe。
- 概览和工具镜像均使用固定定位，不分配会话布局列。根据正文旁实际余量和窗口高度隐藏概览；工具镜像独立保留，并按可用高度限制数量。
- 小窗口默认收起执行概览，顶部同一按钮可临时展开或再次收起；这不会改变持久化开关偏好，工具镜像仍可独立显示。
- 顶部按钮与概览共用实际可用空间判断。窗口较宽但侧栏导致正文余量不足时同样支持手动展开；按钮选中态与实际可见性一致。切换页面或会话后清除小窗口临时展开状态。
- 输入框上方显示变更文件数与新增、删除行数；消息末尾与输入框增加间距和渐变过渡。
- 概览因为窗口变窄而隐藏时，同时卸载创建菜单，避免菜单通过 Portal 残留在页面上。
- 概览新增执行过程列表：最近的思考、工具、计划和日志会以实时状态显示；点击条目会定位到对应的完整执行记录，运行中的条目显示加载动画，完成的条目显示完成标记。

## 验收证据

| 检查 | 结果与证据 |
| --- | --- |
| TypeScript 检查 | `pnpm --filter @lumo/desktop run check` 通过 |
| 生产前端构建 | `pnpm --filter @lumo/desktop run build` 通过；`work/agent-install-research/execution-float-final-build.log` |
| 桌面端测试 | 23 个测试文件、153 项测试通过；`work/agent-install-research/host-recovery-all-frontend-tests.log` |
| macOS 原生自动验收 | `scripts/verify-execution-float-native.mjs` 通过；`work/agent-install-research/execution-float-native-result.json`，Provider 适配器调整后的最新回归见 `provider-adapters-execution-float-native.log`，完成时间 2026-11-07 03:55 UTC |
| 真实进程 | 本地 Agent 通过 MCP 启动真实后台 PTY，Agent 本轮结束后进程继续产生输出，恢复终端仍使用同一进程 |
| 来源和文件 | 从导入记录读取原始 PNG，并在代码查看器显示实际 Git 差异 |
| 镜像身份 | 网页恢复原标签，插件恢复同一 iframe；终端没有被重复创建 |
| 独立开关与布局 | 关闭执行概览时工具镜像继续显示；概览切换不改变会话宽度 |
| 窗口尺寸 | 验证 1600×940、1440×940、1080×760、780×580；窄窗口默认隐藏概览，镜像保持在窗口边界内，点击顶部按钮可在 780×580 临时展开并再次收起 |
| 菜单生命周期 | 菜单展开后缩小窗口，菜单随概览隐藏，不残留 Portal |
| 页面生命周期 | 切换设置页时，执行概览、工具镜像及原生网页均不在其他页面上残留 |
| 事件恢复 | 丢弃实时事件后通过持久事件回放补齐真实任务的输出和完成状态，文本没有重复 |
| 原生实点 | 操作独立验收应用，实点恢复网页、开关执行概览、展开创建菜单并将演示文稿任务填入当前草稿 |
| 执行过程列表 | 单元测试覆盖工具输出、状态和原消息定位；原生验收覆盖执行浮层开关、窗口缩放和工具镜像恢复 |

本次小窗口交互复验：桌面 24 个测试文件、156 项通过；原生脚本补充验证 `compactManualToggle`、`compactPreferencePreserved`、`compactButtonState`、`compactPageReset`、`constrainedWideManualToggle`。最新日志为 `execution-float-native-latest.log`，前端生产构建为 `execution-float-final-build.log`。这些检查覆盖真实 macOS WebKit，不代替最终发布构建与其他平台验收。

2026-11-07 18:27（北京时间）再次验证用户要求的“小窗默认收起，点击仍能打开”：类型检查与桌面 156 项测试通过；重新编译并运行隔离 macOS 客户端，780×580 的手动展开/收起、按钮高亮、偏好保留、页面切换重置，以及正文余量不足的宽窗口手动展开均通过。日志：`work/agent-install-research/execution-float-compact-recheck.log`；结果：`execution-float-native-result.json`（2026-11-07T10:27:36.445Z）。本轮运行的是隔离验收应用，未替换用户安装版本。

整工作区收尾：`pnpm check`、`pnpm test`、`pnpm build` 均通过。测试包括桌面 144 项、服务端 24 项（另 1 项 Redis 多实例场景未运行）、共享 Web 1 项、Figma 7 项、知识空间 2 项、AgentPlay 服务 19 项及查看器 361 项；Rust 全量另有 138 项通过、13 项忽略。日志为 `work/agent-install-research/final-workspace-{check,tests,build}.log` 及 `provider-adapters-rust-tests.log`。生产构建保留现有大资源包体积提示，不能描述为零警告。Provider 调整后的宿主恢复原生回归同时通过，见 `provider-adapters-recovery-native.log`。

## 能力边界

2026-11-07 连接复用改动后的最终回归：`connection-pool-execution-float-native.log` 通过，同时 `connection-pool-recovery-native.log` 和 `connection-pool-accounts-native.log` 通过。整工作区检查、测试和构建均通过；桌面 149 项、Rust 144 项通过（另 14 项需对应环境显式执行）。本次执行浮层使用的真实后台 PTY 与工具镜像没有因 CLI 连接复用被重启或重复创建。

后台进程列表展示 Lumo 托管的真实 PTY，包括通过内置终端 MCP 启动的进程。外部 Agent CLI 的私有终端如果没有公开接管接口，不能从日志重建成可交互终端，其执行日志继续保留在执行记录中。

原生验收使用隔离数据目录、本地协议夹具、真实 PTY、原生 WebView 和测试插件。测试插件验证插件宿主的镜像生命周期；不代表 Figma 远端 API 的额度限制已经解除。Windows 本轮未进行原生界面实测。

2026-11-07 团队宿主迁移后的原生复验通过：`host-team-overlay-native.log` 再次验证小窗手动展开/收起、按钮状态、偏好保留和跨页重置，并覆盖真实 PTY、MCP、工具镜像、来源图片、文件 diff 和持久事件回放。当前桌面 176 项、Rust 198 项通过；本轮没有替换用户安装版本。

2026-11-07 文件检查点接入后的原生复验通过：`checkpoints-overlay-native.log` 再次确认小窗口默认收起且可手动展开/收起，按钮实际状态、持久偏好保留和跨页重置均正确。最新 `execution-float-native-result.json` 时间为 2026-11-07T12:04:52.801Z；本轮未替换用户安装版本。

2026-11-08 01:31（北京时间）针对“小窗默认收起，点击仍能打开”再次复验。当前工作区已有该交互实现，本轮补充原生回归：780×580 手动打开后缩放到 920×620 仍保持打开，可再次收起和展开，且不挤占会话宽度。macOS WebKit 隔离客户端全部通过，记录 `compactResizePreservesOpening`、`compactToggleNoLayoutShift`；桌面 30 个测试文件、183 项测试及 TypeScript 检查通过。日志：`work/agent-install-research/execution-float-compact-latest.log`；结果：`execution-float-native-result.json`（2026-11-07T17:31:47.445Z）。本轮未替换用户安装版本，也未发布部署。
