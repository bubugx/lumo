# 恢复后首次发送不确定时的显式处理

状态：已实现并通过 macOS 原生客户端及针对性回归。本阶段未发布、未替换用户安装的应用；整体 P1–P3 任务继续。

## 行为与边界

历史补入在向原生 Agent 发送首轮任务前写入持久记录。进程在请求与确认之间退出时，空原生线程不能证明任务从未执行，也不能据此自动重发。原有的精确首轮核对继续保留：能准确确认已经送达时继续原上下文；不能确认时保留原始发送证据。

本阶段将这类待处理任务接入侧栏的「工作区恢复」入口。用户可以关闭窗口或选择「保留现场」，均不修改记录。选择「停止使用此原生上下文」需要再次确认已核对文件、后台进程及外部操作的实际结果。确认只使这条上下文失效，不重新发送任务、不撤销已经发生的副作用、不删除当前文件或原始聊天。下一条由用户手动发送的任务使用新的上下文与当前 Lumo 对话记录。

此操作不能保证停止此前可能已经离开本机的外部请求，也不将本地未收到确认当成上游未执行。界面明确说明用户需要核对实际结果。原生历史补入证据不清空、不改写成「从未发送」，不借显式选择制造自动重试。

## 实现

- `checkpoints/restore/continuation/seed/recovery.rs` 提供列表及处理 IPC。列表只返回恢复 ID、会话 ID 和任务 ID，不向 WebView 暴露历史补入正文、原生分支 ID、模型密钥或环境配置。
- `Attempt.detached` 向后兼容旧记录；原始任务和发送文本完整保留，完整性摘要更新在同一事务提交。
- 确认时重新核对恢复阶段、会话与任务归属、送达证据和活跃回执。该会话仍有任务启动或执行时拒绝处理；已确认送达时也拒绝按未知发送处理。有待执行消息或仍活跃的目标/循环/团队编排时需先处理队列并暂停持续任务，避免上下文选择与自动派发竞争。
- 私有确认与 `host_sessions` 原生 ID 失效使用同一个 SQLite 事务。发布仍要求保存的投影消费到实际事件头，过旧界面不会覆盖新事件；失败时两者一并回滚。
- 原生启动校验和已经创建但尚未发送的 `InputGuard` 均检查退休标记，旧窗口无法重新使用原分支。重复请求不会再发布事件或改写文件。
- 已删除的恢复会话仍可处理其未知发送记录，不会重新创建已删除的会话。
- 救援文件列表与未知发送列表独立加载；一侧损坏不会遮住另一侧可用的处理入口。处理窗口遵循当前页面/会话作用域。

## 验收

实际原生验收使用隔离的 `studio.lumo.qa.seed-recovery` 应用目录、生产 App/store/IPC、SQLite/Git 和持久 stdio CLI 协议夹具；不使用用户正式应用目录，不代表新的外部订阅账号正向验收。

1. 首先执行普通任务并通过公开协调器恢复文件与原生分支。Lumo 前置历史早于此原生线程，恢复后空分支确需一次性补入历史。
2. CLI 收到第一次任务但不返回确认，验证私有发送记录已保存且宿主回执仍为 `running`，对实际应用进程发送 SIGKILL。
3. 重启后确认回执为 `interrupted`，未自动重发任务，独立恢复入口可达。
4. 实点「停止使用此原生上下文」及「保留现场」，确认记录未改变；错误会话归属被接口拒绝。
5. 再次明确确认，验证旧原生 ID 清空、完整消息历史不变；重复调用不增加事件。
6. 用户手动发送新任务，实际原生执行完成。全程恰好两个执行轮次、一个控制 fork 和一个未确认发送；原始未知发送记录仍保留，不被重复补入。

界面使用实际恢复组件在 Chrome 中验证浅色、深色和 480px 窄窗口，检查明确确认、取消、会话已删除状态及事件同步失败的错误展示。截图已人工查看。

证据：

- `work/agent-install-research/seed-recovery-native-result.json`
- `work/agent-install-research/seed-recovery-native.log`
- `work/agent-install-research/seed-recovery-ui-result.json`
- `work/agent-install-research/seed-recovery-rust-regression.log`：337 通过，0 失败，22 忽略。忽略项包含由父测试显式拉起的子进程助手及要求外部环境的测试。
- `work/agent-install-research/seed-recovery-workspace-check.log`：全工作区类型和生成契约检查通过。
- `work/agent-install-research/seed-recovery-workspace-tests.log`：全工作区通过，桌面 190 项通过；服务端 24 项通过，1 项需要 Redis 多实例环境的测试跳过。
- `work/agent-install-research/seed-recovery-workspace-build.log`：全工作区构建通过，原有大资源包提示保留。
- `work/agent-install-research/seed-recovery-restore-regression-native.log`：原有公开恢复、真实强退、删除原会话后的救援补偿完整复跑通过。
- `work/agent-install-research/seed-recovery-quota-order-test.log`：按任务身份模拟额度失败，消除并行启动先后假设；五个独立进程复跑通过。
- `work/deploy/screenshots/seed-recovery-light.png`、`seed-recovery-dark.png`、`seed-recovery-narrow.png`。

检查点保留/GC、Forge 写操作、外部 OAuth MCP 和其他尚未验收环境仍在整体计划中；本阶段不能作为全量交付完成依据。
