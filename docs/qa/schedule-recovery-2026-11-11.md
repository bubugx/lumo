# 定时任务恢复与团队证据改进验收记录

日期：2026-11-11。本轮按用户提出的六项问题检查并继续修复现有实现。目录无 Git 元数据，不能提供基线提交或提交 SHA。此前 `schedule-contract-2026-11-11.md` 是历史验收记录；本文件描述本轮最终源码与新增验证，不将历史阻断结论静默改成已通过。

## 当前结论

权限选择、执行权限归一、运行权限快照、编辑合并、删除及一次性消费状态已有实现。本轮生产入口回归确认这些行为，并补齐以下两个恢复能力与团队证据入口。源码和自动化验证已完成；完整 Tauri 应用内的三种权限 × 自动/手动六路径验收尚未完成，不能宣布完整原生端到端验收通过。

| 问题 | 核查与修复 |
| --- | --- |
| 权限保存与执行不一致 | 当前 runScheduledTask 已使用计划保存的 ask/auto/full，非法/缺失值归一为 auto；沿用新建继承默认、旧计划不继承新默认、历史权限不补造的逻辑。表单增加逐模式说明，ask 明示可能等待人工处理。 |
| 计划状态与执行状态混淆 | 回归验证一次性已触发、暂停、运行结果分别呈现；普通字段编辑保留 nextRun；表单开启后触发保留最新消费状态；删除不复活计划，保留原会话。 |
| 无回执长期待核对 | 重新核对先同步宿主持久事件，再核对命令/持续任务回执。新增显式“核对未接纳并封存旧会话”恢复操作；宿主以 SQLite IMMEDIATE 事务确认会话没有任何命令记录，并持久封存此 sessionId 的后续派发入口。不能仅因查询返回 null 认定未启动。 |
| goal/loop 整体终态歧义 | Workflow.view 新增 lifecycle，保留 execution 为 null 的既有 UI 协议；complete、cleared、paused、blocked、error 可区分。清除的 execution.start 回执为 cancelled。调度核对保存宿主工作流 ID、revision 和状态，不能用单轮 succeeded 代替整体完成。旧宿主 null 投影无 lifecycle 时继续保留未知。 |
| 复核入口与边界 | 团队复核证据移至工作流主区域；显示团队 ID、结果快照、证据及包含相同快照的原消息定位。无匹配原消息则显式说明，避免定位到后来一轮复核。成员回复标注“成员陈述”，不再默认绘制成功勾号。明确此快照不证明当前文件仍是复核时版本，也不把自报测试通过升级为系统执行证据。 |
| 等待下一步不清楚 | 任务详情增加前置任务、成员占用任务、审批原消息入口；缺失前置记录明确指出；暂停/等待补充提供查看原始要求和继续位置的提示。未开展用户实验，不声称缩短处理时间。 |

## 恢复协议与边界

新增宿主 IPC `host_schedule_seal_unaccepted(sessionId)`，表 `host_dispatch_seals(session_id, sealed_at)`。封存与接纳共用 SQLite 写事务；普通 agent.run、持续任务提交、团队提交、队列变更均检查封存。竞争只有两种合法结果：派发先获得接纳，封存失败；或封存先提交，延迟派发被拒绝。封存不会启动或重发 Agent，不会删除会话，不会自动补发已消费的 occurrence。恢复后可从计划显式创建新一轮执行或删除计划，旧会话不能再启动任务。

已有任何宿主命令/操作记录时不按“未接纳”封存，必须读取真实回执或处理原任务。无法关联历史记录、旧宿主不提供新字段、宿主通信/存储失败时继续保留待核对，不提供超时解锁或强行删除。命令回执同时校验 commandId 与 sessionId；持续执行按工作流 ID 与 sessionId 匹配。新核对结果保存在 runs.resolution，可在卡片查询来源、标识及版本。

**执行语义保持原边界：先保存本次触发，再启动 Agent。若保存成功至启动之间应用退出，可能漏执行；不保证严格执行一次。** 页面已明确展示这条边界。退出/休眠后仅补跑尚未消费的到期计划，不补发已消费但未启动的 occurrence。

## 验证记录

- `pnpm --filter @lumo/desktop check`：通过。
- `pnpm --filter @lumo/desktop test`：43 文件、347 项通过。包含权限六路径、未知状态封存回执校验、丢失终态事件后主动同步、跨会话回执拒绝、持续任务 complete/cleared 区分、编辑竞争和删除保护。
- `cargo test --lib host_ --quiet`：124 项通过，3 项原有 ignored，0 失败。包含本轮新增封存/派发竞争、持久化重启、延迟普通执行/持续任务/团队/队列接纳拒绝及持续任务终态证据测试。ignored 不计入通过。
- `cargo test --lib permission_modes_reach_native_cli_and_full_mode_still_waits_for_answers --quiet`：1 项通过；夹具验证三种权限与四种协议及 full 下问题回答。原生准备 tests 在 host_ 集合中通过，单独执行为 8 项通过。
- Chrome 无头浏览器隔离夹具：生产 SchedulesPage / TeamWorkbench；测试权限编辑保存、原 nextRun/消费状态保留、复核展开、前置任务导航；1280×960 / 375×960、light/dark 截图，无页面横向溢出、无 pageerror。检查截图后取消复核范围文字的两行截断，并限制复核面板滚动高度，保留图谱空间。

证据目录：`work/schedule-recovery-2026-11-11/`。含 typecheck.log、desktop-tests.log、native-tests.log、browser-check.mjs、browser-result.json、四张 UI 截图与隔离夹具。夹具使用独立 localStorage key 和 no-op send，不读取用户配置，不执行真实 Agent；浏览器通过不代表原生保存、IPC、CLI 或审批端到端通过。原生单测及 CLI 夹具也不能替代完整 Tauri 应用验收。

## 修改位置

- apps/desktop/src/lib/schedules.ts、host-execution.ts、types.ts：核对刷新、恢复入口、工作流终态读取、可追溯核对依据。
- apps/desktop/src-tauri/src/host_store.rs、lib.rs、host_execution.rs、host_team.rs、host_queue.rs：封存及全部相关接纳检查；可区分的整体生命周期。
- apps/desktop/src/components/Schedules.tsx、TeamWorkbench.tsx、src/lib/team-activity.ts、src/team-progress.css：恢复操作、执行边界、复核证据、等待定位、文本证据范围及布局。
- apps/desktop/tests/schedules-runtime.test.ts、team-activity.test.ts 与对应 Rust 模块内测试：关键行为和竞争回归。
