# 定时任务权限与生命周期架构决策（2026-11-11）

负责人：架构师。输入：`docs/product-strategy-review-2026-11-11.md` 的 PRD-S01/S02；S03 仅核实。结论：S01、S02 可进入按顺序实现；本交付没有修改产品代码，未确认整体完成。

## 1. 核验范围与事实

本轮读取项目上级及项目内 AGENTS.md，未发现文件；当前目录无 Git 元数据，不能生成提交差异。直接核对 TypeScript 调度、页面、store、runtime、Rust preparation、权限适配和既有测试源码。产品方报告的 283 项通过与探针是交接证据，本轮未重跑，也没有浏览器或原生运行验收。

| 事实 | 源码证据 | 影响 |
| --- | --- | --- |
| 自动与手动共用入口，创建 Session 写死 full | `apps/desktop/src/lib/schedules.ts:29`、`:53` | PRD-S01 成立；修复应落统一入口 |
| 默认权限有有效值校验与旧会话回退 | `apps/desktop/src/lib/permission-preferences.ts`；`store.ts:260` | 复用有效值判断，但旧任务不能套用“当前会话权限”回退 |
| 原生准备缺失/null 回退 auto，非法字符串拒绝 | `apps/desktop/src-tauri/src/host_preparation.rs:215` | 定时任务在进入 Session 前归一；保留原生拒绝非法会话的防线 |
| 权限不是统一的沙箱保证 | `apps/desktop/src-tauri/src/types.rs:5` | Codex ask/auto 均 workspace-write；Claude 对应 default/acceptEdits；界面不能称 ask 为只读 |
| 表单保存无条件 nextOccurrence，复制旧 value，仅 runs 用最新值 | `apps/desktop/src/components/Schedules.tsx:180` | 编辑期间若已触发，可能覆盖新 enabled/nextRun；不能只修重算条件 |
| 启动前 await save，save 是串行合并写入 | `schedules.ts:80`；`store.ts:223` | 保留持久化先行；错误分支目前未显式 await save |
| send 会空返回，异常也可能由内部捕获 | `store.ts:579`、`:617`、`:1029` | resolve 不是成功/接纳回执；不得直接映射 completed |
| 普通 runMember 等待终态；持续命令有独立生命周期 | `hub-runtime.ts:899`、`:1042`；`store.ts:1003` | 防重需检查 sessionBusy 与排队内容，不能只看两种 Session status |
| 当前模块级 Set 只覆盖单个主界面进程 | `schedules.ts:29`；`App.tsx:267` | 不可宣称跨设备/跨进程 exactly-once |

产品探针 `work/product-strategy-2026-11-11/schedule-permission-probe.json` 确认 ask/auto 在发送前成为 full；本轮独立源码核验与之吻合。没有证据证明全部 CLI 实际权限语义、重启竞争或浏览器交互均正确。

## 2. 最小方案与边界

选择：保持本地计划由主界面调度，执行及审批继续归现有 Session/宿主；在 `schedules.ts` 集中计划操作与防重。在 `permission-preferences.ts` 提取共享权限归一函数，不增加新调度服务，不更改协议生成类型，不复制宿主执行状态机。

替代方案比较：仅替换 full 最小但遗漏非法历史数据、用户选择与可追溯性，不满足 S01；把全部定时迁入 Rust 可解决更广的持久 claim 问题，但涉及唤醒、迁移和宿主所有权，不属于本轮；在 UI 分散实现删除/暂停容易重复已有快照竞争，拒绝。

所有权契约：

- ScheduledTask 持有未来配置、nextRun、enabled、单次触发标记及最多 50 条索引记录。
- 新 Session 持有每次实际执行配置；修改计划不修改已有 Session。运行记录补充不可变的权限快照；之后用户修改会话权限时仍能辨认初始权限。
- Session/宿主事件决定运行状态；计划不得把一次触发或 send resolve 改写为成功。
- 模块内锁只持有启动/执行调用期间的排他权；锁释放后仍检查计划关联的全部 Session 是否忙碌，不受 runs 的 50 条截断影响。
- 删除计划保留全部 Session 与 scheduleId；历史入口是原会话列表。删除后计划卡及其 50 条索引一起移除，不新增“已删除计划档案”。

## 3. S01 权限接口与兼容

建议新增纯函数 `normalizePermissionMode(value: unknown): PermissionMode`：仅接受 ask/auto/full，否则 auto。permissionPreference 继续保持自己的有效默认→有效旧会话→auto 顺序，不能先把非法默认归一成 auto 而跳过旧会话兼容。

调用规则：新建计划使用 normalizePermissionMode(store.defaultPermissionMode)；切换 Agent 不重新继承权限；编辑/执行既有计划以计划保存值归一，不受后来默认变化影响。载入旧计划后显示归一值，保存时写回；执行入口必须再次归一，覆盖恢复快照及测试绕过 UI 的情况。有效 full 原样保留，不能猜测历史用户是否主动选择。

ScheduledTask.runs 元素增加可选 `permissionMode?: PermissionMode`；新记录必填运行时归一值，同一值写入 Session。历史记录没有快照则显示“历史权限未记录”，不能用当前任务权限补写，也不能将当前可修改的 Session 当作历史权限证明。保留现有字段兼容，不改全局 Status。

UI 使用现有 Select 与权限文案。展示任务保存权限、三种模式含义和运行时初始权限；ask 表述为请求批准，auto 使用现有产品定义，full 明示完全访问。CLI 是否支持具体审批流程依据现有适配器和实际夹具验证，不臆造统一只读隔离或静默升级 full。

## 4. S02 计划修改接口

在 `schedules.ts` 提供统一的 `saveScheduledTask`、`setScheduledTaskEnabled`、`deleteScheduledTask` 及 `isScheduledTaskBusy`。具体返回结构可与既有风格一致，但必须 Promise 可观察、失败通知且表单保留。UI 不直接替换 schedules 数组。

`saveScheduledTask(draft, original?)`：

1. original 是打开表单时的原配置，用于区分创建、编辑及用户实际修改的字段。编辑时计划已删除则拒绝，不能重新创建。
2. 原子读最新 store，用 original 与 draft 做字段级差异，只应用用户改动的配置字段。runs、enabled、nextRun、单次触发标记由最新值保留；表单不拥有这些字段。若同一配置字段被外部更改且用户也改动，返回冲突并要求重新载入，不能静默覆盖。
3. 仅频率及该频率生效的时间参数变化才重算：once/daily/weekdays 比较 time；interval 比较 intervalMinutes。名称、提示词、项目、Agent、模型、权限变化保留 nextRun，包括已经到期或已经触发的单次任务。
4. 创建或修改有效时间参数时校验有限数值与未来时间；普通字段修改不能因旧 once 时间已过而被拒绝。interval 须有限且 >=1，不能让 Infinity 进入 nextRun。
5. 修改时间参数清除旧单次已触发标记，保留当前 enabled；暂停任务修改计划后仍暂停。保存前的运行使用原快照，之后触发使用新配置。
6. update 后显式 await save；失败提示“未确认保存”，禁止 onClose 后伪装成功。不能无条件回滚整个 snapshot，防止撤销同时到达的宿主事件。

单次计划增加可选 `lastTriggeredAt?: number`，只在自动触发 claim 时更新。手动立即运行不消费未来计划，不改 enabled/nextRun/lastTriggeredAt。状态投影：enabled 为真→待触发；disabled 且 once 且存在本轮 lastTriggeredAt→一次性已触发；其余→已暂停。新启用或修改时间参数清除标记。

兼容：旧 disabled once 无法从 runs 判断此前是否手动运行，因此无标记时继续显示“已暂停”，可附历史原因未记录；禁止用“存在运行记录”猜测为自动已触发。新数据可精确区分，升级不重放旧任务。

`setScheduledTaskEnabled(id, enabled)`：读最新值；暂停只影响未来。重新启用 once 时 nextRun=max(原 nextRun, now+60000)，并将 time 格式化为对应本地 datetime-local，界面与实际执行一致；重复任务沿用 nextOccurrence。等待批准仍允许暂停未来计划，提示当前执行继续。

`deleteScheduledTask(id)`：确认文案说明保留会话及结果；确认后在同步临界区重新检查启动锁、关联会话 sessionBusy、hostQueued 排队消息。忙碌则拒绝，引导打开会话停止或取消队列；不提供隐式停止。同步删除后才 await save；运行入口第一步也同步查询存在并加锁，中间无 await。两种顺序只能得到“删除先完成则不启动”或“启动先 claim 则删除拒绝”。仅禁用按钮不构成防线。

## 5. 执行、错误与恢复契约

1. runScheduledTask 在第一次 await 前完成最新条件检查、加锁、构造配置快照、添加 Session/记录、消费自动 occurrence。自动检查 enabled 与有限 nextRun<=now，手动绕过 due 但不绕过忙碌与有效配置。
2. isScheduledTaskBusy 至少检查模块锁、所有 scheduleId 关联会话的 sessionBusy、未消费的 hostQueued 消息；运行和删除必须共用同一判定。/goal、/loop 可由现有 send 解析，不另创一种调度语义；持续执行 active 时继续阻止重叠。
3. await save 成功后才 send。保存失败不启动、不自动恢复原 nextRun 重试；记录 claim 保存失败原因，并尝试持久化失败状态，二次保存仍失败明确通知。禁止吞掉持久化错误。
4. send resolve 后取最新 Session：completed/error/cancelled 才是对应终态，thinking/approval 保持运行中。idle 且无用户消息/助手运行证据时记未启动；不能显示成功。
5. 为避免污染全局 Status，运行索引可加 `detail?: string` 与 `dispatchState?: "not-started" | "unknown"`。仅明确 preflight/no-op 可判 not-started；已有派发迹象却缺少可确认结果为 unknown，展示“待核对”，禁止自动重发。助手 runId 可能在 IPC 前创建，本身不是宿主接纳证明。
6. no-op 检查在 send 返回后执行，不因一段时间无输出或仍等待批准判失败。未知运行保守阻止重叠与删除，先用原会话/宿主投影核对；最新宿主终态可以清除 unknown，并持久化对应结果。若无法确认，保留待核对，交审阅者确认恢复路径，不能按超时自动释放。缺少可用核对路径时属于待解决阻塞，不能交付一个永久锁住且无说明的计划。
7. 错误状态更新必须 await save；finally 释放模块锁。宿主仍显示活动则索引错误不能解除忙碌。实时显示始终优先 Session/宿主，索引是缺失会话时的回退。

现有先 claim 后启动策略存在“持久化成功、启动之前进程退出”导致漏执行的窗口；它提供本地正常路径的防重及不自动重放，不提供 exactly-once。维持产品既有取舍，重启后不自动重发已消费 occurrence。对该窗口用故障注入验证并如实记录。主界面单实例假设、原生投影恢复顺序需工程核验，若不成立应报告阻塞，不引入第二调度者补跑。

性能保持 O(任务×会话) 现有量级，runs 上限 50；不为未测规模创建索引库。UI 可按渲染批次构建 session Map 减少重复 find，但不是首批验收依赖。

## 6. S03 核实结果与探索边界

当前定时 Session 未设置 providerInstanceId/nativeModel/contextIds；`provider-instances.ts:instanceAgent` 中无实例 ID 返回基础 Agent，不能解释为自动选择列表第一个账号；显式实例失效会拒绝。`hub-runtime.ts:609` 以当前配置准备，原生路径调用 host_prepare_single，再选择当前资源。未绑定账号/资源意味着按当次默认和选择规则解析，并非固定执行环境。

S03 仅将上述事实交产品探索顾问，不新增字段或配置面板。E01/E02 等探索仍等待探索顾问与产品战略负责人共同范围决策，本架构不以建议代替批准。

## 7. 任务依赖与交付边界

```mermaid
flowchart TD
  A[本架构评审交付] --> B[S01 权限归一、选择、快照、行为测试]
  B --> C[S02 集中操作、生命周期、竞争与错误恢复]
  C --> D[独立代码审阅与故障注入复核]
  D --> E[真实浏览器与原生隔离夹具验收]
  E --> F[产品战略负责人归纳已实现范围]
  F --> G[协调者复核整体交付]
  H[探索顾问文档] --> I[产品共同评估]
  I --> J[获准后另行架构及开发任务]
```

工程任务先以空 paths 独占串行，避免事前遗漏真实依赖；预计文件为 lib/schedules.ts、lib/types.ts、lib/permission-preferences.ts、components/Schedules.tsx、必要的计划样式、tests/schedules-runtime.test.ts 与 QA 文档。原则上不改 Rust 生产适配器和全局 send 签名；确有证据需变更时在交接说明扩展原因并交独立审阅。

审阅者只读；界面/原生验收任务只写 QA 证据。验收发现代码问题交工程师修复，修复后必须重审受影响范围；不要以不断增加测试运行次数替代失败处理。产品战略负责人只在全部前置完成后汇报，失败及未验证项如实保留，最终完成由协调者核验。

## 8. 风险与验收清单

- [ ] S01：ask/auto/full × 自动/手动六条路径，保存值、Session、记录快照、原生准备 request 一致；非法、null、缺失回退 auto；旧 full 保留；修改全局默认不改旧任务。
- [ ] S01：默认继承、切换 Agent、编辑、关闭重开、真实持久化重启验证；历史缺快照不伪造。
- [ ] S02：间隔任务只改名称/指令保留 nextRun；已过期单次只改文案可保存；改生效时间参数重算；无效时间拒绝；启用过去 once 的 time 与 nextRun 一致。
- [ ] S02：表单打开后 occurrence 触发再保存，不恢复旧 enabled/nextRun；编辑已删除计划不复活；同字段冲突不静默覆盖。
- [ ] S02：双击运行、tick+手动、审批中、持续目标、排队消息、启动/删除交错均无第二次启动；覆盖超过 50 条历史关联会话。
- [ ] S02：暂停不停止当前运行；一次触发与执行结果分开；删除重启后计划不存在且历史会话保留。
- [ ] 恢复：save 失败零 Agent 启动；send no-op 不成功；准备失败、IPC 模糊结果、状态保存失败保留证据；未知不自动重试；claim 后崩溃不重放。
- [ ] 独立审阅：核查全局普通会话权限兼容未回退、无快照覆盖宿主事件、未把 runId 当接纳证明、未承诺 exactly-once。
- [ ] 运行相关行为测试、桌面 TypeScript 检查及既有测试；记录命令、实际数量及结果。Rust 夹具沿用已有 `permission_modes_reach_native_cli_and_full_mode_still_waits_for_answers`，另核查本次定时 Session→host_prepare_single 链路；仅 adapter 夹具通过不等于完整验收。
- [ ] 真实开发服务用 Lumo terminal_start，browser_open/snapshot/click/fill 验证权限选择/删除/编辑/状态；检查脚本错误、实际视口和横向溢出，明暗及窄窗工具不支持时写验证缺口。
- [ ] 原生使用隔离配置和工作区，覆盖审批等待→回答/停止→释放防重；不使用真实用户项目或付费账号证明功能。工具、平台或夹具缺失须记录，不能以浏览器 mock 代替原生证据。

最高风险：权限归一错误提升到 full；保存旧表单复活已消费计划；未知派发释放锁导致重复执行；持久化失败被当作成功。上述四项为阻止交付的缺陷，不能靠降低断言或延长超时消除。
