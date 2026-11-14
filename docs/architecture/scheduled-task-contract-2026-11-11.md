# 定时任务权限与生命周期正式契约

日期：2026-11-11。负责人：架构师。结论：PRD-S01/S02 架构评审通过，可以按下列边界进入工程实现；产品实现与运行验收尚未完成。

本契约复用 `docs/schedule-architecture-review-2026-11-11.md`，落实 `docs/product-strategy-review-2026-11-11.md`。本文件对工程范围及错误分类的细化优先于早期文档的预计范围。S03 仅核实，不阻塞 S01/S02；不包含云调度、远端仓库写入、权限适配器整体重构及公开发布。

## 1. 可核查证据与验证边界

本轮重新读取产品需求、隔离探针和现有源码。探针记录 ask/auto/full 在 send 前均成为 full；它是产品方已有执行证据，本轮没有重新执行探针。源码独立核对如下：

| 核验点 | 当前事实与证据 |
| --- | --- |
| 统一入口 | `apps/desktop/src/lib/schedules.ts:29` 自动、手动共用 runScheduledTask；`:53` 写死 full |
| 权限兼容 | `apps/desktop/src/lib/permission-preferences.ts` 保留有效默认→有效旧活动会话→auto 的安装配置兼容逻辑 |
| 原生准备 | `apps/desktop/src/lib/hub-runtime.ts:664` 普通 native 单轮创建 input.session；`:688` 调用 host_prepare_single；Rust `host_preparation.rs:215` 读取 permissionMode，缺失/null 为 auto，非法字符串拒绝 |
| 执行完成 | `hub-runtime.ts:1040` 等待结果；`store.ts:579` 的 send 有通知后返回路径及内部 catch，返回类型仍 Promise<void> |
| 持久化 | `store.ts:223` 合并串行 save；`schedules.ts:80` 启动前 await save，但 catch 未显式保存失败状态 |
| 编辑竞争 | `components/Schedules.tsx:180` 保存重算 nextRun，除 runs 外沿用旧表单字段 |
| 当前防重 | 模块 Set + runs 中关联会话的 thinking/approval，未覆盖全部 scheduleId 会话、持续执行与排队 |
| 实际审批语义 | Rust `types.rs:5` Codex ask/auto 都是 workspace-write；Claude 使用 default/acceptEdits/bypassPermissions，ask 不能标作统一只读沙箱 |

现有原生夹具 `engine_tests.rs:1399` 的 permission_modes_reach_native_cli_and_full_mode_still_waits_for_answers 覆盖四种协议，但本轮未运行。既有 283 项测试通过是产品交接记录，不构成本次实现验收。本轮无浏览器、Tauri 或跨平台运行结论。无 Git 元数据，不提供提交 SHA。

## 2. 方案选择与状态所有权

选择在 schedules.ts 集中计划操作、归一和防重，复用现有 Session/宿主执行与审批。不新增队列、后台守护或全局状态机。仅替换 full 不能满足 UI、兼容与追溯要求；迁移全部调度到 Rust 超出本次必要范围。

| 数据/行为 | 所有者与约束 |
| --- | --- |
| 未来配置、enabled、nextRun | ScheduledTask；计划修改不影响已创建 Session |
| 实际执行与审批状态 | Session/宿主事件；计划消费不代表执行成功 |
| 每次权限 | 创建 Session 时归一并写入运行记录不可变快照；后续编辑计划或会话不改快照 |
| 运行索引 | 最多 50 条；不作为所有活跃会话的完整集合 |
| 启动互斥 | 主界面模块内锁，首次 await 前完成条件检查及占用；执行结束后仍须检查宿主/Session 是否忙碌 |
| 删除后历史 | 原 Session 和 scheduleId 保留，计划及卡片内运行索引删除；历史通过原会话入口访问 |

模块锁不提供跨设备、跨进程 exactly-once。主界面单实例和恢复顺序需要工程验证；不成立时报告阻塞，不增加第二个补跑者。

## 3. 权限与类型兼容契约

`normalizePermissionMode(value: unknown): PermissionMode` 只接受 ask/auto/full，其余 auto。提取有效值判断供 permissionPreference 复用，不能破坏有效旧活动会话回退。不要把 permissionPreference 整体用在旧计划上，以免继承无关会话权限。

- 新建：归一 store.defaultPermissionMode；切换 Agent 不重置用户选择。
- 编辑与执行：归一任务保存值；后来修改全局默认不改变旧任务。归一值可保存回计划，执行入口仍再次校验。
- 有效历史 full 保留；非法、null、缺失值不得提升为 full。
- runs 增加可选 permissionMode；新记录必填。历史缺失时显示“历史权限未记录”，不拿当前任务/Session 值伪造过去。
- 可选 lastTriggeredAt 记录本次单次自动消费；可选 detail 与 dispatchState: not-started/unknown 表示启动异常，不扩大全局 Status。

UI 复用现有 Select 和权限含义，计划卡与运行记录均可查；具体 CLI 的差异依现有适配器及实际验收说明，不声称模式名等于跨 CLI 一致沙箱。

## 4. 计划操作接口

以下接口归 schedules.ts；公开方法失败须可观察并保留用户输入，显式 await save。UI 不直接替换 schedules 数组。

| 接口 | 契约 |
| --- | --- |
| saveScheduledTask(draft, original?) | original 缺省表示创建，存在表示编辑；编辑找不到 ID 时拒绝，不复活删除计划。只合并 original→draft 实际修改的配置字段；同一字段在最新值中发生不同修改则报冲突。runs/enabled/nextRun/lastTriggeredAt 保留最新状态，由计划操作修改。允许独立创建/编辑参数代替可选参数，但语义必须明确。 |
| setScheduledTaskEnabled(id, enabled) | 暂停仅取消未来触发。重启 once 使用 max(原 nextRun, now+60000)，同步显示与之对应的本地 time；重启重复计划用 nextOccurrence。重新启用清除旧单次消费标记。 |
| isScheduledTaskBusy(id) | 检查启动锁、所有 scheduleId 关联会话的 sessionBusy、未消费的 hostQueued，以及未核对的 unknown；不只扫描最近 50 次 runs。 |
| deleteScheduledTask(id) | 确认后再次同步检查 busy，忙碌拒绝并导航原会话停止/取消队列。只删除计划，不隐式取消执行。同步移除后 await save，失败显示保存未确认。 |
| runScheduledTask(id, manual) | 首次 await 前查询最新存在性/条件、占锁、快照配置及 claim；手动不消费未来计划，自动检查 enabled 与有限 nextRun<=now。 |

时间变更判定只比较生效字段：frequency 改变，或 once/daily/weekdays 的 time 改变，或 interval 的 intervalMinutes 改变，才重算 nextRun。普通字段修改保留已到期 nextRun，已过期/已触发 once 可改名称、权限或指令。修改时间参数清除消费标记，保持最新 enabled；interval 必须有限且 >=1。

状态投影：enabled=true 为待触发；disabled、once 且 lastTriggeredAt 有值为一次性已触发；其余为已暂停。旧 disabled once 无标记时不能根据“有历史运行”猜测自动触发，因为可能只是手动运行。

保存基于最新值同步合并后再 await；不在 await 后把整个旧快照写回。发生保存失败时保持表单及“保存未确认”提示，不回滚整个 store 撤销宿主事件。重试保存必须允许在内存已改、磁盘未确认的情况下再次 await save，不能因“字段无变化”直接返回成功。

启动与删除必须在同步临界段完成判断：删除先移除则启动查询不到；启动先占锁则删除拒绝。确认弹窗打开期间发生启动也由提交时检查拦截。

## 5. 接纳、完成与故障恢复

链路为 runScheduledTask → save claim → send → prepareMember → host_prepare_single → run_agent → 现有事件/结果。该原生准备分支仅适用于普通 native 单轮；/goal、/loop 继续走已有持续执行，不假定都走同一分支。

不得把 Promise<void> resolve 当接纳或 completed。最小方案不改全局 send 签名：返回后读取最新 Session/宿主投影，明确终态才显示对应结果；thinking/approval 保持活跃。idle 且无用户消息或执行证据可判明确未启动；runId 在 IPC 前可生成，不能单独证明宿主接纳。

按阶段处理错误，不能将整个 try/catch 的所有错误都写成执行失败：

1. claim 保存失败：零 Agent 启动，记录未启动与保存原因，尝试保存错误；再次失败明确通知。不恢复 due 时间自动重试。
2. 明确 preflight/no-op：not-started，不能显示成功；消费过的自动 occurrence 不自动回滚重发。
3. 已有派发迹象但无法核实：unknown，显示待核对，保守禁止重叠和删除，不按超时认定结束。原会话/宿主投影提供核对入口；权威终态到达后可清除 unknown 并持久化。无可用核对恢复路径则不能通过验收。
4. 执行终态已确认但随后保存失败：保留真实终态，另显示结果保存未确认；不得覆盖 completed 为 error，更不能据此再次启动。
5. 持续执行 active 或队列未消费：即使 send 返回、模块锁释放，仍 busy。不要因无输出、长命令或审批等待判失败。

错误记录保存要显式 await，并捕获二次保存异常；finally 只释放进程内锁。实时状态优先宿主/Session，已有活动证据不能被 catch 写入的索引 error 覆盖后解除防重。

保留“先消费并持久化、后启动”的原有恢复取舍：持久化成功至 Agent 启动之间崩溃可能漏执行，重启不自动重放该 occurrence。故障注入必须验证并记录限制，不承诺严格一次执行。退出/休眠期间尚未消费的到期计划恢复后补跑一次，不追赶全部间隔积压。

## 6. 精确工程写入范围

现有工程任务 `arch-schedule-build-20261111-01` 按本清单执行，现有任务授权为空路径串行，本表进一步约束实际改动。不得另建重复工程任务。

| 可写路径 | 用途 |
| --- | --- |
| apps/desktop/src/lib/schedules.ts | 集中操作、调度、状态判定、错误与恢复 |
| apps/desktop/src/lib/permission-preferences.ts | 共享有效值判断及归一，保留安装兼容 |
| apps/desktop/src/lib/types.ts | ScheduledTask 及 runs 的可选兼容字段 |
| apps/desktop/src/components/Schedules.tsx | 权限控件、编辑保存、计划状态、删除确认、恢复导航 |
| apps/desktop/src/styles.css | 仅计划卡/表单相关样式和响应式修订 |
| apps/desktop/tests/schedules-runtime.test.ts | 新增生产入口行为测试与异步/故障注入 |
| apps/desktop/tests/commands-schedules.test.ts | 必要日历边界回归 |
| apps/desktop/tests/permission-preferences.test.ts | 新增共享权限兼容回归 |
| apps/desktop/src-tauri/src/host_preparation/tests.rs | 测试补充，确认定时形态 Session 三种模式进入请求 |
| docs/qa/schedule-contract-2026-11-11.md | 工程改动、命令、数量、原生证据与缺口 |
| work/schedule-contract-2026-11-11/ | 隔离夹具及运行证据，不保存账号密钥 |

Rust 生产代码、全局 send/协议签名、依赖清单和其他功能不在此清单。若工程证明无法在此范围闭合接纳核对，报告具体调用链和最小补充方案，交架构复核后扩范围，不自行大改。不得写入用户真实配置/项目作为夹具。

## 7. 验证与阻断清单

- [ ] ask/auto/full × 自动/手动六条路径，任务、Session、运行快照、原生 preparation request 一致；非法/null/缺失 auto，历史 full 保留，历史无快照不伪造。
- [ ] 默认继承与旧活动会话偏好兼容分别覆盖；修改全局默认、切换 Agent、关闭重开、持久化重启不改变保存权限。
- [ ] 普通字段保持 nextRun；时间参数改变重算；过期 once 文案可保存；恢复 once 实际时间一致；非法/无限时间拒绝。
- [ ] 表单打开后自动触发再保存，不复活旧 enabled/nextRun；删除后旧表单保存拒绝；同字段并发修改冲突；保存失败后可再次确认保存。
- [ ] 双击、tick+手动、等待审批、goal/loop、队列、历史超过 50 条均不重叠；删除先/启动先两种交错；暂停不停止当前运行。
- [ ] 删除保存并重启后无计划，历史 Session 完整；一次触发与成功分开，手动不消费计划。
- [ ] claim 保存失败零启动；no-op 不成功；准备失败、派发未知、终态后保存失败分类准确；未知能核对恢复且不自动重发；claim 后崩溃不重放。
- [ ] TypeScript：pnpm --filter @lumo/desktop check；行为测试用 pnpm --filter @lumo/desktop exec vitest run tests/schedules-runtime.test.ts tests/commands-schedules.test.ts tests/permission-preferences.test.ts，再运行桌面完整测试并记录实际数量。测试命令以最终文件存在为准。
- [ ] Rust：在 apps/desktop/src-tauri 运行 cargo test --lib host_preparation::tests 及 cargo test --lib permission_modes_reach_native_cli_and_full_mode_still_waits_for_answers。不能用放宽断言、延长超时掩盖问题。
- [ ] Tauri：隔离配置/工作区启动实际桌面，三种模式分别覆盖自动与手动，观察 host_prepare_single 的 request 及 fixture CLI 行为；记录审批→回答/停止→释放防重。单测、适配器夹具或浏览器 mock 都不能单独代替该完整链路。
- [ ] 浏览器：Lumo terminal_start 管理服务，browser_open/snapshot/click/fill 验证权限选择、编辑、暂停、单次状态、删除及错误反馈；记录实际视口、脚本错误、溢出和可覆盖的明暗/窄窗结果。保存快照/截图；缺少截图或尺寸控制则明确缺口。

权限提升、旧表单复活计划、未知派发重复执行、持久化失败伪装成功均为交付阻断项。浏览器或原生工具失败时保留未验证，不替其他角色确认通过。

## 8. 任务依赖与交接

```mermaid
flowchart LR
  A[本契约] --> B[已有工程任务 S01 再 S02]
  B --> C[已有独立审阅任务]
  C --> D[已有实际浏览器与原生证据验收任务]
  D --> E[已有产品汇报任务]
  E --> F[协调者复核]
```

沿用 arch-schedule-build-20261111-01、arch-schedule-review-20261111-02、arch-schedule-acceptance-20261111-03、arch-schedule-product-report-20261111-04，任务编号和依赖不重复生成。工程先读本正式契约；审阅只读，验收只写已授权 QA/证据路径；发现问题退回工程并复核。

S03 核实：当前不设置 providerInstanceId/nativeModel/contextIds，无实例 ID 的 instanceAgent 返回基础 Agent，不代表选列表第一个账号；资源按当次配置准备。是否固定账号、模型或资源仍待产品决策。本文件不批准 E01/E02 等探索实现。
