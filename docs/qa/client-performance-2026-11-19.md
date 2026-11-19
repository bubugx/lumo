# 客户端性能与资源管理验收（2026-11-19）

## 结论与范围

保留 React 19。已经定位到的主线程状态编码、Markdown 排版时机和订阅范围问题都属于实现开销；迁移 Vue 3 不能直接消除 JSON 编码、IPC 复制及大段富文本 DOM 布局。没有做 Vue 3 对照原型，因此不宣称比较过两个框架的性能上限。

本次同时修复按 Agent 记住模型、目录引用重复、资源移除、共享资源安装目录指引和宿主执行事件队列。其他任务正在调整角色模式、Office 插件等，共享工作区的这些修改保留，不归入本次性能归因。

## 性能调整

- 桌面状态快照由 Worker 完成 JSON 和 UTF-8 编码，通过 transferable ArrayBuffer 和原生二进制 IPC 保存。原生解析与落盘在 blocking pool 执行，保留原保存串行锁和宿主恢复状态更新语义。
- Markdown 在视口附近才订阅解析，缓存命中立即显示原有富文本。滚轮/触摸快速滚动期间延后发布新解析结果，最后一次滚动后 120ms 恢复；完整正文始终可读，流式追加保留已排版前缀。
- 新增测试确认滚动不断延长等待时不会提前发布，停止后正常发布；解析失败或 Worker 不可用保留完整文本。
- 现有精确 store 订阅和历史分批渲染继续保留。后台更新验收增加了计数器确实观察到初始组件渲染的断言，避免以未插入计数器的空结果误判隔离成功。

## 生产构建浏览器测量

使用本机 Chromium、生产 Vite 构建、真实 React 组件/store 和合成历史。桥接接口使用测试夹具；这些数字不等同于 macOS WebKit 全链路体验或远程模型耗时。各组顺序执行；报告单次样本，不作为统计显著性结论。

长历史：4 个会话，每个 180 条消息；Agent 回复含约 25KB 工具输出和 22 组 GFM 段落/表格/代码块，输入时持续更新回复。

| 指标 | 本轮调整前，4 倍限速 | 最终构建，4 倍限速 | 最终构建，不限速 |
| --- | ---: | ---: | ---: |
| 首次点击至消息绘制 | 566ms | 313ms | 111ms |
| 后续点击至消息绘制 | 195～225ms | 184～204ms | 51～55ms |
| 自动化单字符输入耗时 P95 | 38.3ms | 24.6ms | 3.5ms |
| 最大 long task | 434ms | 273ms | 68ms |

自动化输入耗时包含 Playwright 往返开销，不是 INP。首次激活另含懒加载、Worker 启动与初次布局，验收与重复切换分别设置预算。完整结果：`work/deploy/screenshots/heavy-before.json`、`work/deploy/screenshots/heavy-final-4x.json`、`work/deploy/screenshots/heavy-final-1x.json`。一次与测试/类型检查同时执行的 4 倍限速样本输入 P95 为 77ms；保留日志，不以它作为独占负载对照。

快速双向滚动：4 倍限速、持续输出、321 条历史完整展开，检查锚点及截图实际文字。延迟发布 Markdown 前后，本轮样本帧间隔 P95 为 33.4 → 16.8ms，最大间隔 466.6 → 283.2ms。最大值仍明显超出一帧，不能宣称彻底消除长帧或恒定 60fps。不同轮次的浏览器调度、采样数和输出次数不同，这组数字仅说明本轮观察到改善。

切换稳定性：4 次热切换，逐帧检查末条消息位置、距底部间隙和 3 张产物卡片。所有样本末条消息位移 0px、距底部间隙 0px，产物卡片从首帧保留。

多后台任务：100 个会话，3 个后台 Agent 每 20ms 更新，当前任务输入 P95 4.2ms；后台更新未触发 App / 当前 Conversation 重渲染，角色表单也不随无关消息更新。结果 `work/interaction-performance/after.json`。

快照：23,744,272 字节、4 倍限速。原主线程 JSON+UTF-8 编码 349.7ms；Worker 墙钟编码 174.5ms、期间最大采样帧间隔 115.4ms，编码字节完全一致。结构化克隆、内存分配和 GC 仍可能造成停顿，Worker 不表示零阻塞。结果 `work/deploy/screenshots/snapshot-encoding-performance.json`。

## 原生及功能验证

- 真实 macOS WebKit + Tauri 二进制 IPC：中文长历史保存重读及恢复游标一致，保存期间采到 12 帧；真实资源创建、扫描、移除、从回收目录读取完整 Skill 包均通过，未注册根目录被拒绝。结果 `work/deploy/snapshot-resources-native-result.json`。
- UI 回归确认 Skill 引用、拖入文件夹引用、@ 文件夹引用均不随输入增殖，切换 Agent 及刷新后模型恢复，MCP 移除经过确认并调用原生接口。
- MCP、Skill、rules、knowledge 移入共享资源回收目录，Skill 保留完整目录而非只移走 SKILL.md。扫描列表外路径和非注册工作区不可移除。
- 安装请求向普通及角色 Agent 提供具体项目/全局 `.lumo` 路径，并在安装类当前消息再提醒，覆盖恢复会话。属于执行指令约束，并非文件系统沙箱；不会擅自迁移已安装的 Agent 私有资源，也不能保证 Agent 永不违背指令。
- 原执行停止截图把存储错误与队列满混用，且来自另一台设备，没有该次日志，无法证明具体原因。现合并相邻同元数据的文本增量，拆分超大文本，保持事件落盘后发布；分别报告队列、单条事件、数据库锁、磁盘及权限原因。12,000 条突发增量完整性、Unicode、持久化顺序和异常边界测试通过。

## 检查命令与结果

- `pnpm check`：全项目通过。
- `pnpm test`：全工作区通过；最终缓存改动后单独重跑桌面测试，71 文件、447 项通过。
- `cargo test --lib`：702 通过，39 忽略，无失败。
- `LUMO_NOV19_QA=1 node scripts/verify-conversation-fixes.mjs`：引用、模型记忆、移除通过。
- `LUMO_SNAPSHOT_PERF=1 node scripts/verify-conversation-fixes.mjs`：编码对比通过。
- `LUMO_SCROLL_QA=1 node scripts/verify-conversation-fixes.mjs`：完整历史、锚点与快速滚动通过。
- `LUMO_SWITCH_STABILITY=after node scripts/verify-conversation-fixes.mjs`：逐帧稳定性通过。
- `LUMO_INTERACTION_PERF=after node scripts/verify-conversation-fixes.mjs`：多后台任务与渲染隔离通过。
- `LUMO_HEAVY_PERF=after node scripts/verify-conversation-fixes.mjs`：4 倍限速通过；`LUMO_PERF_CPU=1` 再跑不限速通过。
- `node scripts/verify-snapshot-resources-native.mjs`：真实 WebKit / 原生接口通过。

同一浏览器验证脚本的不同模式必须顺序执行，它们共用构建输出。测试数据和原生 QA 使用独立实例，不修改用户正式会话。

## 本地交付

- 最终 `pnpm run client:build mac-arm64` 完成。客户端 0.1.43 的更新签名、SHA-256、签名版本及篡改拒绝均验证通过；本地安装应用经过 `codesign --verify --deep --strict`，安装后二进制与本次构建一致。
- 已替换 `/Applications/Lumo.app`，旧版备份到 `work/local-app-backups/Lumo-before-0.1.43-20261119T134742Z.app`。没有退出用户正在运行的客户端；需退出并重新打开才能运行新版本。安装记录 `work/deploy/client-install-0.1.43.json`。
- 根据追加请求，将本地 `~/.lumo/plugins/lumo.office` 从 0.3.2 更新到 0.4.0。写入新的不可变 release 后原子切换 manifest，保留旧 release、data、授权和原有启用状态，不重写正在使用的工作区。启动时 `refresh_installed_plugins` 自动读取新资源；新权限与原权限一致。
- 插件 27 项测试和完整浏览器 UI 验证通过，包含连接式任务流水线、fork/join、实时耗时、任务上下文、回放、375/550/1440 布局与暗色主题。独立实例真实 WebKit/WebGL2 插件验收也通过（`work/office-native/result.json`），覆盖分工与流水线、实时耗时、上下文来源及回放。安装文件与构建文件逐一校验 SHA-256；安装记录 `work/deploy/office-install-0.4.0.json`，旧 manifest 保存在 `work/local-plugin-backups/`。
- 本地包 `work/artifacts/Lumo-0.1.43-mac-arm64.zip` 和 `work/artifacts/lumo-app-office-0.4.0.tgz`。本次尚未向服务器发布。

## 追加：输入区域自动协作入口

角色模式输入框由纯数量文本改为两个 16px 头像、自动协作标签和数量徽标；最终入口约 127×24px。数量表示可调度的角色目录规模，不表示全部角色参与当前任务。有实际参与者时头像优先展示参与者，目录单独标记“已参与”。

组件从 `MemberPicker` 改名为 `RoleDirectory`，移除无用的 patch 参数。目录中的角色行只用于浏览，编辑通过明确的铅笔按钮进入；执行中仍可打开目录，角色配置修改保持禁用。桌面输入提示和移动端目录入口统一使用自动分工协作表述。

`LUMO_ROLE_DIRECTORY_QA=1 node scripts/verify-conversation-fixes.mjs` 通过：52 个角色、头像数、按名称搜索、无成员复选操作、执行中目录可读、原会话 roleIds 保持为空、明暗主题及 540px 桌面窄窗口不溢出，入口宽不超过 130px、高不超过 26px。桌面及移动端类型检查通过。截图位于 `work/deploy/screenshots/role-directory-*.png`。最终本地包在此前 0.1.43 基础上再次构建，包含用户确认要求缩小后的入口；服务器没有发布这个版本。

## 追加：空会话误显示回到底部按钮（待合并发布）

旧滚轮处理在收到负 deltaY 时直接设置 atBottom=false，即使页面没有滚动空间。没有实际 scroll 事件时状态无法纠正。现在仅在存在滚动空间时暂停跟随，通过实际滚动距离同步按钮；空会话禁止展示返回消息按钮。定位消息后也测量实际位置；ResizeObserver 同时观察视口，内容缩短或视口变高时同步状态。

专项 `LUMO_BOTTOM_BUTTON_QA=1 node scripts/verify-conversation-fixes.mjs` 通过空欢迎页双向滚轮、短历史无溢出、长历史上滚显示、点击返回隐藏、底部下滚不显示及历史缩短清除按钮。桌面类型检查通过。快速双向滚动、4 倍 CPU 限速、持续输出与完整历史回归通过；切换稳定性 4 次采样底部间隙与末条消息位移均 0px。按用户要求，此项仅修改源码并验证，不打客户端包、不替换本地安装、不发布，等待其他调整统一发布。
