# 定时任务 S01/S02 工程实现与验证记录

> 后续修复记录：见 [定时任务恢复与团队证据改进验收记录](schedule-recovery-2026-11-11.md)。该轮新增宿主原子封存恢复及可区分的持续任务生命周期；本文件保留当时的验收事实，完整 Tauri 六路径验收仍未完成。

日期：2026-11-11。任务：arch-schedule-build-20261111-01。负责人：工程师。

**结论：已有可审阅实现和通过的自动化证据；尚未达到完整交付验收。** 未知派发无回执、持续执行终态投影歧义仍是恢复阻断项，完整 Tauri 六路径验收未执行。不得据本文件宣布整个需求完成、发布或解除后续独立审阅。未扩展到 S03、E01/E02。

## 输入、现有修改及范围

已阅读产品策略评审、定时任务架构评审和 `docs/architecture/scheduled-task-contract-2026-11-11.md`。此前架构核验未发现 AGENTS.md；本轮再次搜索项目及上级也未发现。目录没有 Git 元数据，不能提供提交 SHA 或完整基线 diff。

接手时 `schedules.ts`、`permission-preferences.ts`、`types.ts` 已存在部分核心变更，页面仍用旧保存逻辑。本轮保留并补齐这些实现；没有覆盖整个项目或回退他人修改。接手时的调度及页面副本保存在工作证据目录，副本仅用于审阅，不被产品导入。实际源码、测试 SHA-256 见 `work/schedule-contract-2026-11-11/manifest.json`。

交付文件：

- `apps/desktop/src/lib/schedules.ts`：权限归一、集中计划操作、字段合并、同步互斥、运行分类及只读核对。
- `apps/desktop/src/lib/permission-preferences.ts`：共享合法值判断和归一，保留安装配置的旧活动会话回退。
- `apps/desktop/src/lib/types.ts`：使用已有可选 lastTriggeredAt、运行权限快照、dispatchState、detail 兼容字段；历史无权限记录不补造。
- `apps/desktop/src/components/Schedules.tsx`：权限选择、单次状态、持久化反馈、保留表单的保存重试、计划删除确认、原会话及重新核对入口。
- `apps/desktop/src/styles.css`：仅计划标题及运行记录换行，防止窄窗内容挤压。
- `apps/desktop/tests/schedules-runtime.test.ts`、`apps/desktop/tests/permission-preferences.test.ts`：生产入口的隔离行为测试。
- `apps/desktop/src-tauri/src/host_preparation/tests.rs`：定时形态 Session 的权限 preparation 回归；Rust 生产逻辑未改。

UI 使用 ui-ux-pro-max 的确认、可播报错误和保留输入原则；复用现有 Modal/Select，不引入组件库。

## 实现行为

自动和立即运行使用相同入口。ask/auto/full 写入新 Session 及运行快照；非法/null/缺失归一为 auto，有效 full 保留。新建继承有效全局默认，切换 Agent 不重置权限。计划编辑不修改已经创建的 Session。

编辑仅应用原始表单到草稿之间发生变化的配置字段。同字段并发不同修改报冲突；运行索引、启用状态、下次时间和单次消费标记保留最新值。仅修改生效的频率/时间参数才重算时间，过期单次仍可改名称、指令和权限。保存失败不回滚整个 store；表单保留并可重试。新建第一次落盘失败后，重试按内存已有计划进行保存，不额外创建计划。

自动单次消费后显示“一次性已触发（不代表执行成功）”。手动运行不消费未来计划。重新启用单次计划至少移到一分钟后，按本地分钟向上取整，time 和 nextRun 一致。暂停只影响未来触发。删除在提交时重新检查忙碌，只移除计划，保留原 Session 及 scheduleId。删除落盘失败时显示未确认，可再次保存。

首次 await 前检查并取得模块锁；检查所有 scheduleId 关联 Session 的 sessionBusy 和未消费 hostQueued，不依赖最近 50 条索引。未知派发也阻止启动和删除。原生终态、普通任务的明确终态回执可核对解除未知；runId、Promise resolve、渲染侧 error 或后续无关会话成功均不能证明原运行成功。已确认运行结果不因后续会话轮次或结果落盘失败而改写。

持续执行使用宿主 execution 视图核对，不把某一轮 done/receipt succeeded 当作整个 goal/loop 完成。明确的宿主 paused/error/blocked 可分别投影停止、失败或待处理。无法区分的终态保留未知，见下文阻断项。

## 本轮实际运行

命令均在项目根执行，Rust 命令目录为 apps/desktop/src-tauri。完整标准输出保存在工作目录。

| 命令 | 实际结果 | 证据 |
| --- | --- | --- |
| `pnpm --filter @lumo/desktop check` | 退出 0 | typecheck.log |
| `pnpm --filter @lumo/desktop exec vitest run tests/schedules-runtime.test.ts tests/commands-schedules.test.ts tests/permission-preferences.test.ts` | 3 文件，58 项通过 | behavior.log |
| `pnpm --filter @lumo/desktop test` | 42 文件，336 项通过 | regression.log |
| `cargo test --lib host_preparation::tests` | 8 项通过，含新增 scheduled Session 准备测试 | native-preparation.log |
| `cargo test --lib permission_modes_reach_native_cli_and_full_mode_still_waits_for_answers` | 1 项通过；测试体循环 3 种模式 × 4 种协议，另含 full 模式下问题回答夹具 | native-approval-fixture.log |

回归输出中已有 Node localStorage ExperimentalWarning，未屏蔽。没有调整超时、放宽既有断言或修改依赖以获得通过。没有必要再重复未变更的 Rust 测试。

行为测试覆盖：六种模式/触发组合，非法历史值，旧偏好回退，启动 claim 保存失败零派发，二次保存失败，no-op 非成功，执行终态后保存失败，持久 claim 快照恢复不重放，编辑期间触发，同字段冲突及独立字段合并，删除后旧表单拒绝，保存失败后重试，单次重新启用时间一致，无限/非法间隔，删除保留历史，启动/删除两个顺序，双击/tick/立即运行互斥，暂停不取消当前运行，goal/loop/queue/approval/thinking 无运行索引时仍防重，宿主回执核对，后续会话成功不覆盖原未知，以及持续执行的一轮成功不冒充整体成功。

持久 claim 的崩溃用例是**恢复第一份 save 时捕获的真实运行状态快照**，未杀死实际应用进程，不能视为完整崩溃重启验收。测试复用了生产 schedules.ts；store 与桥接依赖隔离，未调用真实 Agent。

Rust preparation 证明定时形态 Session 的 ask/auto/full/null/缺失进入原生准备请求符合约定，非法字符串被拒绝。协议夹具证明既有适配器行为，**两者不能拼接宣称自动/手动→真实 Tauri→审批→回答/停止整个链路已验收**。

## 实际浏览器交互与边界

使用 Lumo terminal_start 启动开发服务。第一次 1420 端口已占用，服务启动失败；改用独立 1431 端口，未停止原有进程。当前服务 terminalId：`d18f56b0-79a2-40eb-be68-59803d6d60bd`，命令 `pnpm --filter @lumo/desktop exec vite --host 127.0.0.1 --port 1431`。用户可从后台终端列表接管。

隔离地址：`http://127.0.0.1:1431/@fs/path/to/Lumo/work/schedule-contract-2026-11-11/browser-fixture.html?v=2`。页面渲染生产 SchedulesPage 与实际 store，种子是工作目录中的虚构计划/会话，不使用用户配置。夹具不启动 App 的全局调度。

最初夹具缺少 React preamble，加载失败；补入 Vite preamble 后恢复。随后发现工具浏览器暴露了 Tauri 桥，直接 save_state 被 ACL 拒绝；页面正确保留输入并显示“保存未确认”。此拒绝是**浏览器原生桥 ACL**，不是自动审批拒绝，也不是原生验收成功。

为完成剩余组件交互，夹具显式用隔离 key `isolated-schedule-contract` 的 localStorage 替代 save，并将 send 替换为 no-op，页面也明确标注。此后真实 browser_open/snapshot/click/fill 验证了：

- 过期且已消费的单次计划修改名称及权限为 auto 后保存，仍显示已触发。
- 启用单次显示未来时间，暂停显示已暂停。
- 删除确认说明保留历史，确认后计划消失。
- 新建默认 ask，可选择 full；模拟保存失败后表单保留，恢复隔离保存并再次提交后关闭表单，未重复创建。
- 点击深色、浅色夹具按钮后快照无脚本错误或横向溢出。

相关文本快照见 browser-snapshots.json。已保存成功和错误状态。固定视口为 **768×960**；当前工具没有尺寸调整或截图能力。本轮没有截图、375px 窄窗、视觉对比度、完整 App 导航或键盘焦点验收，不能声称明暗视觉通过。浏览器组件夹具替代了原生保存/派发，明确不证明原生持久化、重启、审批或真实 CLI 权限。

## 未解决事项及最小后续建议（阻断完整验收）

1. **无回执未知派发无法闭合恢复。** prepareMember/IPC 异常可在生成助手 runId 后由全局 send 捕获，Session 变 error，但没有 native done，也可能没有 host_command_receipt。缺失回执不能证明未派发。原会话导航及重新核对已提供；没有权威结果时持续禁止启动/删除。现有 stop 主要筛选 thinking/approval 消息，error 消息未必会被送往 stop_agent，不能承诺“到会话点停止”必能解除此分支。建议架构为准备失败提供明确阶段/未派发证据，或提供原子宿主取消与核对结果；涉及全局 send/宿主接口，超出本次可写范围，未擅自修改。
2. **持续执行终态视图有歧义。** Rust host_execution.rs 的 Workflow::view 对 cleared 或 complete 都返回 execution:null；某些清除路径与真正完成都可能 status:completed。宿主视图没有保留可区分的终态原因。在此情况下本实现保留 unknown，不能根据一轮 succeeded 擅自判整个 goal/loop 成功。建议在已有宿主视图暴露可核查的 lifecycle outcome（complete/cleared/paused 等）和原 execution ID，再补最小前端映射与真实链路测试。当前测试明确覆盖 null 歧义保持未知；模拟视图中显式 complete 分支不是现有原生已经提供该字段的证据。
3. **实际 Tauri 验收未执行。** 需要在隔离配置与工作区里覆盖 ask/auto/full × 自动/手动，关联实际 preparation request、CLI 审批、回答或停止、释放防重，之后验证删除及重启历史。当前工具浏览器 ACL 无法完成这条链；未使用用户真实账号/目录冒充夹具。
4. **故障恢复保留原取舍。** claim 持久化成功到执行之间退出可能漏执行；不自动重放该 occurrence。当前初始记录持久化为待核对，崩溃窗口可能保守阻止后续运行，需结合第 1 项权威核对后解除。模块锁仅单主界面进程，不承诺跨进程/跨设备严格一次执行。

后续沿用现有独立审阅和实际验收任务，不新增重复编号。请审阅者先审本实现与以上阻断；协调者安排架构补充契约和必要写入范围后，再闭合恢复路径及原生验收。本成员未确认整体完成。
