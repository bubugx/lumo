# Lumo 存储、并发与异常边界优化报告

日期：2026-12-16，Asia/Shanghai。优化以任务开始时的当前工作区为基线（HEAD `4c560bf`，包含当时已有的未提交修改）。本轮修复和验证均已完成，未替换用户已有工作。

## 实测结果

| 项目与同口径负载 | 优化前 | 优化后 | 结果 |
| --- | ---: | ---: | --- |
| 插件元数据列表，中位数，101 次调用 | 2.650792 ms | 0.324292 ms | 耗时减少 **87.8%**，约 8.17 倍 |
| 同一列表，P95 | 3.250917 ms | 0.486958 ms | 耗时减少 85.0% |
| 服务端周期清理的无过期检查，3 表各 100,000 行，中位数，31 次 | 10.920083 ms | 0.007292 ms | 耗时减少 **99.93%** |
| 同一清理检查，P95 | 11.261000 ms | 0.027166 ms | 查询从全表扫描变为索引范围查找 |
| 服务端 4 个独立连接并发执行 400 次写入 | 成功 37；锁错误 363 | **成功 400；锁错误 0** | 成功率 9.25% → 100% |
| 服务端首次并发打开，10 个新库，每库 8 个连接 | 成功 9 / 80 | **成功 80 / 80** | 消除本次复现的初始化锁错误及重复加列竞态 |
| 同一条记忆的 8 路并发写入 | 成功 1；外键错误 7 | **成功 8；外键错误 0** | 最终 1 条记忆、8 条来源证据、1 条搜索记录 |
| 桌面端 8 路并发写入 320 条独立插件记录 | 320 条完整，0 错误；146.020 ms | 320 条完整，0 错误；120.643 ms | 正确性保持；单次批次耗时观察值减少 17.4% |
| 删除记忆来源时注入数据库错误 | 来源仍存在，但关联记忆已删除 | **来源、记忆、搜索和抑制标记全部回滚** | 消除部分提交造成的数据丢失 |
| 数据库 A 初始化被旧连接占用，同时打开独立数据库 B | B 超过 1 秒仍未完成，须等 A 释放 | **A 仍被占用时 B 已在 1 秒内完成** | 消除跨数据库的全局锁阻塞 |

清理基准测量的是“当前没有到期数据时，判断并执行三条清理 SQL”的成本，不代表批量删除大量过期行、回收磁盘或整次维护都加速了约 1,500 倍。服务端并发写入的总时间为优化前 3.203 ms、优化后 45.935 ms；优化前大部分操作立即失败，不能据此把较短时间解释为写入吞吐更高。桌面并发总耗时只有一组批次，作为观察值，不作为稳定性能承诺。

## 环境与方法

- Apple M1 Pro，16 GiB 内存，macOS / Darwin 23.4.0，ARM64。
- Node.js 26.13.0，其 SQLite 为 3.54.0；Rust 1.99.1，rusqlite 捆绑 SQLite 3.54.1。
- 桌面测试为 debug 构建，真实本地文件数据库，保留 WAL、FULL 同步和外键约束。
- 桌面列表负载：8 条 JSON 字符串，每条序列化后 900,002 字节，调用真实 `client_storage::records`。保留一个真实 HostStore 连接，与应用运行时一致。
- 服务端负载：sessions、telemetry_receipts、audit 各 100,000 行；Worker 同时释放栅栏，使用独立 SQLite 连接执行写入，没有在业务层重发失败写入。
- 所有压力数据和故障注入数据均来自隔离临时目录或专用原生 QA 实例；未针对用户正式数据库执行压测、故障注入或清理。
- 原始机器可读结果见 [storage-optimization-2026-12-16.json](storage-optimization-2026-12-16.json)。耗时取本机同口径负载，不能直接推广为生产 SLA。

## 检查范围与修复

检查覆盖桌面中央数据库及其调用方、宿主命令回执和事件、工作区快照、插件存储、设计/需求/知识/记忆存储、存储维护、服务端 SQLite、反馈附件和配对过期清理。已有原子文件发布、迁移备份、幂等回执、WAL/FULL、维护短超时等机制继续通过回归验证。

### 插件存储：避免大内容读取并缩短写锁

`client_storage.rs` 原先总会 SELECT 并分配完整 value，之后才根据 includeValues 决定是否返回。即使改为不选择 value，元数据仍与大内容位于同一表记录，首次对比仅得到有限改善，因此进一步增加 `plugin_records_metadata(plugin,collection,key_hash,key_name,bytes,updated)` 覆盖索引。元数据分页、计数和容量求和可以通过索引处理，避免为了少量字段遍历大内容页。

列表的 total 和 items 放入同一个只读事务，防止并发新增、删除期间分页结果来自两个不同快照。需要内容时仍返回完整 JSON，空值和旧迁移记录保持兼容。

批量写入在获取 IMMEDIATE 写锁之前完成操作校验、键哈希和 JSON 序列化；去除整批 Value 克隆，并在同一事务内复用 INSERT/DELETE 语句。容量检查和提交仍在一个写事务内，超额时整批回滚。新增测试验证 10 路 900 KB 写入只有 9 条被接纳、超额写入没有残留；读取和无效批量参数不会等候另一个持有写锁的连接。

### 记忆：去重、来源校验与删除保持原子性

`memory/store.rs` 原先在事务之外查询 existing id。两个连接都看到“记录不存在”后生成不同 id，后一个 UPSERT 命中已存在的记忆，却继续用自己的新 id 写证据，造成外键错误。现使用一个 IMMEDIATE 事务包住来源、设置、抑制检查、去重和全部关联写入。

删除来源原先为每条孤立记忆分别提交，再删除来源；后续语句失败会留下部分删除。现复用一个内部删除函数，让孤立记忆、来源、搜索记录及抑制标记共同提交或回滚。故障测试在删除来源之前触发 SQL ABORT，确认相关数据均保持原状，移除故障后可正常删除。

### 宿主数据库：缩小全局锁范围

`host_store.rs` 原先持有全局 ANCHORS 注册表互斥锁执行打开数据库、切换 WAL、建表和等待。一个数据库的旧读取连接阻止 WAL 初始化时，所有其他数据库的打开也被阻塞。

现将可能等待的 SQLite 初始化移出注册表锁，发布 anchor 前重新检查同路径是否已有连接。保留 anchor 避免最后连接反复关闭 WAL 的行为。新增测试同时验证独立数据库不互相阻塞，以及同一个新库的 8 路打开最终共享一个 anchor、8 条回执完整。

### 服务端：锁等待、初始化迁移与索引

`database.ts` 增加每次 1,000 ms 的 busy_timeout。仅对幂等的首次 WAL 切换增加有界重试，因为 SQLite 可能对该锁升级跳过 busy handler；没有自动重放业务写入。建表、加索引和旧库加列放入一个 IMMEDIATE 事务，阻止两个进程/连接同时观察旧 schema 后重复 ALTER。初始化失败会关闭连接并回滚。

新增 sessions(expires)、sessions(user_id)、audit(created)、telemetry_receipts(created)、releases(plugin_id,created DESC)；反馈图片增加 feedback_id 索引，配对生命周期增加 expires 索引，支持清理、外键级联和最新版本查找。EXPLAIN QUERY PLAN 确认清理查询使用索引；旧库删去索引后重新打开，会补齐索引并保留正常写入。

### 回归中发现的前端边界

修正两个远程生命周期测试的 store mock，使其包含实际调用需要的 syncHostProjection。检查还发现 TaskInbox 对跨设备范围中未找到的 summary 直接读字段，会在打开详情刷新时产生异常；增加存在性检查，并移除一个未使用导入，恢复全部工作区类型检查。

## 验证结果

| 验证 | 最终结果 |
| --- | --- |
| `cargo test --lib` | **922 通过，0 失败，43 ignored**；基线为 916 通过、0 失败、42 ignored |
| `pnpm test`，脚本、桌面、服务端与插件工作区合计 | **1,236 通过，0 失败，2 skipped** |
| 桌面 Vitest | 104 个测试文件、683 项通过 |
| Agentplay viewer Vitest | 27 个测试文件、364 项通过 |
| 服务端测试 | 40 项通过、1 项依环境跳过，包含首次并发启动与独立写锁等待 |
| `pnpm -r --if-present run check` | 全工作区通过；最终服务端修改后另行重跑服务端类型检查通过 |
| 本轮 JS/TS 文件 ESLint、Prettier；`git diff --check` | 通过；新增 Rust 检查文件经 rustfmt 格式化 |
| 原生协议生成检查、架构检查 | 通过；架构 0 违规、0 环 |
| 最终桌面压力库与服务端压力库 | `integrity_check=ok`，`foreign_key_check` 无异常 |
| 最终 macOS Tauri 原生插件验收 | **通过**：真实存储读写、延迟加载、Blob Worker、独立 WebContent 进程、死循环、进程崩溃、运行时异常、消息洪泛和恢复 |

原生验收运行了两轮，第二轮使用最终 Rust 代码重新构建。最终轮收到 267 个进度事件；故障期间按 50 ms 调度的宿主心跳，观察到的最大间隔为 53 ms。该数字用于说明这组故障注入中宿主仍能推进，不代表所有页面的帧时间。

43 个 Rust ignored 条目包含由父测试主动启动的子进程夹具、手动基准，以及依赖已登录 CLI、在线模型或特定平台的检查；不能简单理解为 43 项产品功能未测。本轮手动存储基准已显式运行。两个 JS skipped 分别为需要 Redis 环境的分布式中继测试，以及依环境跳过的持久自签证书测试。

## 复现与证据

```sh
node --experimental-strip-types scripts/benchmark-storage.mjs after
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib \
  client_storage::storage_checks::storage_performance_probe \
  -- --ignored --nocapture --test-threads=1
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
pnpm test
pnpm -r --if-present run check
node --experimental-strip-types scripts/verify-plugin-isolation-native.mjs
```

基准脚本中的 before/after 参数仅标记结果，不切换实现。复现优化前须使用本轮改动前的相同工作区源代码；服务端首次打开的基线另由任务开始时未修改的 database.ts 副本执行。

本地完整日志位于 `work/storage-optimization-2026-12-16/`（被仓库忽略）：

- 基线：`baseline-rust-tests.log`、`baseline-js-tests.log`、`desktop-before.log`、`server-before.json`。
- 失败复现：`memory-race-before.log`、`memory-atomic-before.log`、`anchor-before.log`、`server-startup-baseline.json`。
- 最终：`final-rust-tests.log`、`final-js-tests.log`、`desktop-final.log`、`server-after.json`、`server-startup-after.json`、`native-final.log`。
- 静态检查：`workspace-types.log`、`server-types.log`、`changed-lint.log`、`changed-format.log`、`contracts.log`、`architecture.log`。

## 限制与保留风险

本轮未进行 Windows/Linux 原生验证、线上数据压力测试、长时间浸泡测试，也未调用付费真实模型验证。测试没有发现数据损坏或功能回归，不能据此保证任意负载、磁盘故障或所有操作系统都没有异常。

SQLite 仍为单写者。服务端使用同步 SQLite，在争用时其所在 worker 可被单次锁等待阻塞最多约 1 秒；首次 WAL 切换还具有 1 秒单调时钟重试期限，最后一次 busy wait 可能使整体初始化超过该期限。持续高争用应将数据库操作迁入专用 worker，再依据线上指标决定是否改变存储后端。

新增索引需要少量额外磁盘空间，并在现有大库第一次打开时构建、占用写锁。此次不删除业务数据、不降低同步强度、不增加连接池或依赖；持续大量写入下的索引成本及磁盘增长需要线上持续观测。
