# 团队执行优化与故障修复验收

工作于 2026-11-23 开始，最终整理于 2026-11-24（Asia/Shanghai）。环境为本地 macOS arm64、真实 Tauri/WebKit、生产 React store 与 SQLite 调度器。原有正式客户端和用户失败会话未被替换或重试；所有运行使用独立 QA 标识、临时项目和复制后的二进制。

设计与参考详见 [本地团队执行设计](../architecture/team-operations-2026-11-23.md)。范围包含真实失败排查、规划效率、故障保护、健康状态、独立新增的团队执行台，以及用户提供参考视频的视觉与动效。

## 失败定位

`work/team-2026-11-23-failure-analysis.json` 汇总原有失败运行的只读证据。CLI 约 1.149 秒就绪，首段输出约 362.104 秒，总计约 1265.982 秒；实际继承 `gpt-6-astra / xhigh`。原生日志明确记录上游 HTTP 502 / responseStreamDisconnected，界面最后却显示 checkpoint，随后用通用 model_idle_timeout 结束。

因此修复不靠调大超时：明确连接失败用有界重连保护和 HTTP 原因，重连不注入 checkpoint；短调度默认 medium，实际配置可见，角色目录缩短并提供完整职责召回，避免重复最终复核。

## Rust 与前端

| 验证 | 结果与证据 |
| --- | --- |
| Rust 全量 | 717 通过、39 按原配置忽略，0 失败；`work/team-2026-11-23-rust-full.log` |
| 前端全量 | 72 文件、452 测试通过；`work/team-2026-11-23-desktop.log` |
| 办公室 | 27 测试通过，覆盖共享图与计时；`work/team-2026-11-24-office-tests.log` |
| 团队执行台模型 | 故障、有效模型、验收结果与空状态检查通过；`work/team-2026-11-24-console-tests.log` |
| 工作区检查 | 原生合约、架构和所有应用类型/插件构建检查；`work/team-2026-11-24-check.log` |

Rust 新增覆盖明确 502 的故障窗口、重复重连不重开计时、正常输出恢复、长工具/审批/压缩不误杀、checkpoint 不遮挡重连、实际进程 watchdog 停止后没有再次派发原轮次、显式角色思考深度优先和完整员工职责召回。真实进程 watchdog 用单调时钟测试偏移触发，不实际等待两分钟；断言真实子进程只启动一次 turn。

## 真实模型完整开发案例

命令：`LUMO_ROLE_QA_CASE=development LUMO_ROLE_QA_OUTPUT=work/team-development-efficient-2026-11-23 node scripts/verify-role-mode-real.mjs`。使用本机安装 Codex CLI 与实际配置上游，角色 medium，生产本地调度器。

任务是在临时项目读取 sales.csv，开发无需第三方包的 sales.mjs / run.mjs，编写 README、真实测试和证据，由独立 qa 重新运行并验收。历史契约 SHARED_SALES_CONTRACT 只存在于共享公开历史，模型必须实际 search/read；未选择会话成员，另有无关视觉角色检查自动选择。

最新 `work/team-development-efficient-2026-11-23/verified.json` 与 `development-verified.json` 均 passed=true：

- 5 个调度任务，lead、analyst（开发工程师）、qa 三个角色，未调用 designer。顺序为规划→开发→统筹汇总→独立复核→正式交付，避免前一轮重复安排全量复核。
- 从真实 finalArtifacts 找到并独立读取/执行 sales.mjs、run.mjs、README.md、sales.test.mjs、verify.mjs、test-evidence.json 与 qa-evidence.json，保留在 `artifacts/` 下。没有用模型的完成宣称替代文件检查。
- 外部断言正常输入 total=42、rows=4、byRegion={上海:20,北京:22}；只有表头返回零统计；负数、非法金额、空金额、错误表头被导出 API 拒绝，CLI 实际非零退出；原始 sales.csv 完全未变。
- 实际模型调用 team_context_read，所有 work 的 contextSources 包含 brief，整体独立复核 pass，第二空成员会话 @writer 直接创建 DIRECT.txt 且没有转派。
- 本轮首段反馈 8.740 秒，规划 95.226 秒；开发 271.941 秒、统筹 18.186 秒、复核 137.285 秒、交付 103.949 秒。各角色轮次均实际返回 `gpt-6-astra / medium` 配置。完整任务累计约 626.6 秒，约 10 分 27 秒。

此前同一开发案例也完整通过，`work/team-development-real-2026-11-23/verified.json` 为 6 任务，累计约 672.8 秒。其首段输出 6.647 秒。新提示去掉重复复核后，第二次实际为 5 任务，但模型与上游延迟有波动，不能把两次不同采样当成固定加速比例。原用户失败首段 362 秒同时包含上游 502，不能把差异全部算作调度优化收益。

## 原生并发、长流程与恢复回归

`LUMO_QA_REPORT=work/team-native-regression-2026-11-23.json node scripts/verify-host-team-native.mjs` 通过，passed=true、validated=true。

该验证使用真实 CLI 子进程和确定性协议夹具，累计 156 次子进程轮次，不能说成 156 次真实模型调用。候选员工 52 个，空 roster 直接开工；无冲突写者实际并行，后继等待依赖；真实 MCP 召回、WebView 重载继续、整合/复核/交付、自动修正规划与返工、额度失败取消同伴后明确恢复、运行中用户补充、12 次完整流程、goal/loop 和强制退出后的明确恢复均通过。崩溃不会自动重放写入。

本次夹具计划到首次执行约 275 ms、依赖到后继约 283 ms，是本机进程交接，不含模型推理，不作为线上延迟保证。

## 独立新增执行台与参考视频

用户视频为 25.476 秒竖屏录屏，提取 12 帧保存在 `work/video-reference/`。采用其任务/员工/上下文侧栏、角色到任务网络、下方日志/分发/产出布局、深色网格和状态色；没有复制视频里虚构的任务、60 员工或吞吐计数。

- `node scripts/verify-team-console.mjs`：`work/team-console-qa/result.json` passed=true、errors=[]。生产 PluginHost 与权限投影下，5 个任务节点和 5 条真实依赖、5 条实际分派线、4 个已调用员工；未调用专家与私有提示不显示。HTTP 502 与实际模型可见、重连不显示运行光点；正常 running 显示光点，暂停动效移除；任务详情、验收证据、产物、视图切换、会话隔离、375/768 无页面横向溢出通过。
- `node scripts/verify-team-console-native.mjs`：独立 WebKit 真实插件安装与当前会话快照验收，检查节点、连线、HTTP 故障、有效模型和角色上下文来源。QA 钩子仅附加在测试 surface 内存副本，发布包不含 qa.report。
- `node scripts/capture-team-console-real.mjs`：将最新真实模型开发案例通过生产 PluginHost 呈现，`work/team-console-real/result.json` passed=true，显示真实 5 任务、3 位参与者、review=pass。截图为 `actual-development-team.png`、`actual-development-acceptance.png`。
- 协作办公室迁入共享 team-view 后，`node scripts/verify-office-plugin.mjs` 完整浏览器回归通过；原有 3D 交接与历史回放保留。

视觉验收截图包括 `work/team-console-qa/team-console-running.png`、`team-console-active.png`（故障状态）、`team-console-complete.png`、`team-console-375.png`。真实案例截图与模拟状态切换截图分别保存，不能互称。

## 包与限制

新包 `lumo-app-team-console-0.1.0.tgz`，兼容调整后的办公室包 `lumo-app-office-0.4.0.tgz`，保存在 `work/team-operations-artifacts/`。两者权限均仅 session.read。包用生产 archive validator 再验，不含 QA 脚本。

本轮未提交、推送、发布、替换正式客户端或正式安装插件。新健康/配置字段需要配套当前客户端源码构建。没有保证第三方模型服务永不 502；本地改动保证识别、可见状态、保留证据和不自动重复写入。持久员工指的是角色身份配置和共享工作材料，单任务上下文继续隔离，文件范围锁是宿主协作约束，不把各角色当独立系统安全边界。
