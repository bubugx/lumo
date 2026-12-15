# 多角色、多设备协作与手机协助配对验收记录

日期：2026-12-15，时区 Asia/Shanghai。状态：本轮核心实施与本地验收完成，包含原生完整工作台视觉重放和角色设备／生命周期策略。本文记录本地工作区验证，没有发布客户端、插件或服务端，没有部署。

对应设计：[多角色与多设备协作优化设计](../design/collaboration-role-device-2026-12-14.md)。附件是设计参考，不作为现有能力或验收结果的证据。Orca 参考结论来自固定提交的源码审阅，没有将其描述为运行 Orca 后的实测。

## 证据范围

| 验证层次              | 实际运行内容                                                                                                                      | 结果与边界                                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 真实上游模型          | 已安装 Codex CLI，经生产模型适配器使用 `deepseek-v4-pro`、`reasoningEffort: low`；生产 store、Tauri/WebKit、SQLite 宿主团队调度   | 最终一轮通过。真实模型执行两项并行写入、独立复核、正式交付、显式合入，以及角色资料提议、采纳、撤回持久化；不是受控模型夹具        |
| 双实例原生多设备      | 两个独立 Tauri 实例、独立数据与凭据目录、实际本地 relay、生产设备 RPC、实际 Git 工作副本与成果传输                                | 通过。CLI 使用受控 stdio 协议角色，只替代模型决策；跨实例传输、存储、派发、工作副本、成果包、复核和合入均为生产实现               |
| 手机协助配对原生链路  | 实际本地 relay、Tauri 原生加密连接、生产 `mobileRemote` 分发、`PairingDelegationHost`、B 的真实 `DeviceChannel`／`DeviceRegistry` | 通过。手机与 B 是本机 Node 协议客户端，A 是隔离原生实例；不是实体手机加两台物理电脑的硬件验收                                     |
| 桌面与执行台浏览器 UI | 生产 React 组件、生产插件界面，Chrome 中使用受控快照与 RPC 响应覆盖状态和交互                                                     | 通过。可证明对应界面、主题、导航、草稿和错误行为，不证明外部任务真的执行                                                          |
| 手机 UI               | 生产 React Native 组件经 React Native Web 渲染，受控通道覆盖邀请与审批交互                                                        | 通过。未据此宣称 iOS／Android 原生运行、摄像头权限或系统分享面板已验收                                                            |
| 原生视觉重放          | 将已完成的真实 DeepSeek 记录放入生产 App 和原生插件 WebView，只重放显示                                                           | 通过。9 张 2880 × 1880 完整原生窗口截图，覆盖三种视角的浅深主题、任务详情、角色资料与可选摘要；明确展开原右侧工作台，0 次模型调用 |

本轮不同验证使用相同生产链路的不同输入，但不能互相替代：真实模型通过不等于两台物理电脑通过；受控 CLI 跨机通过不等于收费模型完成了跨机规划；浏览器截图不等于 Tauri 原生视觉验收。

## 真实 DeepSeek low 完整流程

依据：[最终 verified.json](../../work/collaboration-real-20261214-final/verified.json)、[最终 result.json](../../work/collaboration-real-20261214-final/result.json)。记录时间为 2026-12-14 22:32:41（本地时区）。

该轮记录中 6 次实际执行配置均为 `deepseek-v4-pro`、`low`，没有出现额度回退。参与者为项目统筹、资料作者甲、资料作者乙和独立质量复核员。实际阶段为规划、两项工作、协调、复核、交付，共 6 个执行尝试、5 份成果清单；真实观察到甲乙任务同时执行。

验收内容：

- 甲在自己的宿主工作副本创建 `alpha.json`，内容为 `{"side":"alpha","value":17}`；乙创建 `beta.json`，内容为 `{"side":"beta","value":25}`。
- 独立复核员实际读取组合版本并执行 JSON 解析与字段／字节校验；回执包含对应快照和两条验收 checks，最终 `review.verdict=pass`。
- 在显式合入前，脚本检查源项目工作树和 HEAD 未变化；随后调用准备整合与合入接口，最终状态为 `integration.state=finalized`。
- 宿主最终登记 `alpha.json` 与 `beta.json`，脚本在合入后的目标项目重新读取并断言两个对象精确匹配。输出副本：[alpha.json](../../work/collaboration-real-20261214-final/artifacts/alpha.json)、[beta.json](../../work/collaboration-real-20261214-final/artifacts/beta.json)。
- 从已验收成果形成 6 条项目范围资料提议；通过生产角色资料 UI 对其中一条执行采纳，再撤回，重新读取原生持久化状态确认已保存；撤回资料不再进入新的资料选择结果。其余未采纳记录仍是提议。
- 原生插件收到真实运行投影，并检查角色、电脑、交接三种视角可切换。该结论来自实际 DOM／协议断言，不能把本轮无效 PNG 当作视觉证据。

前两轮失败也保留，不能用最终通过覆盖实际可靠性边界：

| 记录                                                                      | 结果                                     | 失败信息与本轮处理                                                        |
| ------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------- |
| [首次 result](../../work/collaboration-real-20261214/result.json)         | 未完成，进入 waiting                     | 复核缺少快照回执和验证证据，宿主拒绝确认交付并保留成果                    |
| [第二次 result](../../work/collaboration-real-20261214-rerun/result.json) | 复核通过，但交付阶段未完成，进入 waiting | 调度安排不是有效 JSON；随后缩短并明确阶段专属控制结构说明，再运行最终一轮 |
| [最终 result](../../work/collaboration-real-20261214-final/result.json)   | 通过                                     | 规划、独立执行、组合复核、正式交付、显式合入完整完成                      |

这是简单独立文件任务的一次最终成功案例，不是模型稳定成功率、复杂代码质量或相对 Orca 效率的统计结论。

## 多设备成果取回与组合验收

依据：[双实例 verified.json](../../work/remote-collaboration-native-20261214/verified.json)、[双实例 result.json](../../work/remote-collaboration-native-20261214/result.json)。首次记录时间为 2026-12-14 22:36:04；角色策略加入后再次运行，最新时间以该报告 checkedAt 为准。

脚本启动两个实际 Tauri 实例，A、B 使用独立 identifier、SQLite、凭据及项目目录。B 项目由临时 A 项目克隆，共同基线提交经过校验；不是仅用同名项目推定同一代码库。受控 CLI 通过实际 stdio 协议接入生产 Agent 流程，没有发送上游模型请求。

真实经过的链路为：

```text
A 的宿主团队任务与实际 attempt
  → 生产 device_dispatch（携带实际 parent runId）
  → 加密 relay 与 B 的 dispatch_device_task
  → B 独立子会话、宿主任务与工作副本
  → B 实际写 remote.json、形成不可变清单
  → A device_wait 获取完成状态和成果包分页
  → 本机 host_collaboration_import 校验并登记
  → A 组合输入版本、独立只读复核、正式交付
  → prepare_integration / finalize
  → 读取 A 目标项目中的实际 JSON 再次断言
```

已确认：

- B 的执行会话启用隔离任务模式，实际文件在 B 的任务工作副本产生；B 原项目始终干净。
- A 取回的 import 来源包含远端 workflow／task／attempt／session、设备任务 ID、本地 parent task／attempt，形成单独可检查的导入工作副本。
- 后续组合、复核和交付执行的输入清单带入远端成果版本；独立复核角色在组合副本中实际解析 `remote.json`。夹具若读不到或值不符会失败，不以成员回执代替文件验证。
- A 在 finalize 前源工作树保持干净，之后生成明确合入回执；目标 JSON 最终为 `{"source":"remote-isolated","total":42}`。
- 最终结果证明实际跨实例传输和原生存储链路贯通，超出仅对 bundle 编解码或 Git 合并函数的单位验证范围。

本案例未覆盖两台物理机器上的网络切换、操作系统权限差异、跨平台依赖缺失和大文件性能，未宣称自动为远端准备仓库或同步模型账号。

## 手机协助配对与授权边界

依据：[手机三方原生 result.json](../../work/phone-assisted-native-20261214/result.json)。记录时间为 2026-12-14 22:14:45。

验收中 A 是实际 Tauri 实例，已有手机和既有协作电脑分别使用不同的实际中继 room。手机四项 RPC 通过既有受信加密 mobile 通道进入生产分发器；B 使用生产协议客户端生成真实 P-256 公私钥和 SHA-256 公钥指纹。

已验证：

- 手机明确创建短期单次邀请；B 申请时，手机查询结果与 B 本地显示的真实公钥指纹一致。
- 批准前 B 的 DeviceRegistry 没有写入邀请链接；错误指纹的批准请求被拒绝。
- 手机批准后 A 创建新永久 room 和独立密钥，通过 ECDH＋HKDF 派生密钥封装给 B；B 保存的是最终永久配对链接，不是临时邀请。
- B 获准后可调用正常电脑协作 RPC，但无法调用手机授权管理 RPC；既有手机与原协作电脑仍可 ping，没有被新连接替换。
- 同一邀请重复批准被拒绝；创建并撤销后续邀请不影响已批准的 B。
- A 的私有 native registry 保存独立 `assisted:<UUID>` channel、可信状态、设备名和真实指纹。

其他安全边界由协议与持久化测试验证：临时邀请在服务重启后仍过期；旧永久配对保持有效；不同 B 公钥不能解封被批准身份的连接；更换手机授权 room 不能恢复上一授权者的邀请。已授权电脑撤销的失败测试确认：服务端未回执时保留 `revokePending`、索引与唯一撤销凭据，本机暂停连接但不宣称服务端已撤销；联网重试成功后才清理长期记录。原生自动恢复和信任检查跳过 `revokePending`。

该原生三方记录早于后续“已授权电脑列表／解除授权”界面的加入；列表、明确确认、失败保留和重试分别有后续浏览器 UI 与逻辑测试证据，不能写成同一原生记录已覆盖全部新管理操作。

服务端兼容要求：新客户端需要 `pairing_lifetimes` 支持短期邀请。旧服务若返回 `expires=0`，客户端明确拒绝协助邀请，不静默降级成永久邀请码。实际发布需把客户端与该服务能力一起纳入发布验证，本次没有部署。

## 浏览器和 RN-Web UI 验收

| 界面             | 证据                                                                                                                                                       | 覆盖                                                                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 团队执行台       | [result](../../work/team-console-collaboration-qa/result.json)                                                                                             | Chrome，宽度 320／540／1120，浅色／深色／自定义主题；角色、电脑、交接视角，任务与 attempt 详情、历史输出边界、动作回执、键盘切换与返回、刷新保留、能力可见性、旧快照兼容、关系图和空状态；无页面错误                                     |
| 主工作台协作融入 | [result](../../work/collaboration-workspace-qa/result.json)                                                                                                | 宽度 1440／480，浅色／深色；原位进度和默认成员消息、可选摘要、补充目标不丢草稿与附件、失效目标拒绝且保留输入、整合与回执核对、不可变 Diff 分页、必须有停止证据才接续、阶段成果取回、故障保留输入、授权电脑列表及明确解除确认；无页面错误 |
| 手机协助配对 UI  | [result](../../work/mobile-pairing-delegation-qa/result.json)                                                                                              | RN-Web，宽度 320／375／430／720；保留原扫码、明确生成／复制邀请、不自动批准、指纹与范围、二次确认、pending 时防重复、结果不确定先刷新、离线禁用、恢复邀请、拒绝与撤销；无页面错误                                                        |
| 角色记录与资料   | [浅色截图](../../work/qa/role-records-2026-12-14/role-memory-light.png)、[窄屏深色截图](../../work/qa/role-records-2026-12-14/role-memory-narrow-dark.png) | 先前本轮隔离 Chrome 验证记录：1180 浅色、480 深色；原角色列表进入记录，自动提议、修改、采纳、修订保持旧生效资料、撤回、项目关联角色对话；无自动发消息和横向溢出。该项没有独立保存的 JSON 报告，证据等级应与前述结构化报告区分            |

上述 UI 场景使用受控数据和 RPC，结果描述已限定到 UI。手机分享／剪贴板在 RN-Web 中的验证不代表实体手机操作系统行为。

## 原生视觉与验收中修正的问题

`work/collaboration-real-20261214-final/` 内的 `console-roles.png`、`console-devices.png`、`console-handoffs.png`、`role-memory.png` 均只截到了菜单栏；实际检查尺寸为 **3840 × 48 像素**，约为先前概述的“4000 × 50”。这四张图片明确作废，不作为窗口内容、布局、主题、可读性或原生视觉通过的证据。

即使该目录 `verified.json` 保存了 `captures` 且 `captureErrors=[]`，也只能说明旧脚本完成截图命令，不能推翻实际图像无效的结论。截图脚本随后增加窗口层级／尺寸筛选和 PNG 最小内容尺寸断言，不能把旧运行结果倒写成新脚本已经验证过。

随后使用 [原生视觉重放脚本](../../scripts/verify-collaboration-native-visual-20261214.mjs) 在独立 QA 实例中读取真实 DeepSeek 记录，运行生产 App、PluginHost 与 macOS WebKit。最终 [result](../../work/collaboration-native-visual-20261214/result.json) 为 `passed=true`，9 个不同场景均保存 **2880 × 1880** 完整窗口，模型调用数为 0，初始读取重试为 0。实际核对了浅深主题、文字层级、对齐、原工作台分区、任务下钻和角色资料；无原生插件脚本错误。

重放脚本初版遇到异步安装和切换时序、重复插件探针，以及后台 WebView 的 requestAnimationFrame 暂停。已改为在 QA 构建的 sandbox 统一注入单一探针、状态保存后再打开现场，并在保存通过报告之前校验截图数量和尺寸。这些失败尝试不作为通过证据。

逐张查看完整图片时还发现：`openTeamConsole` 把工具设为关闭状态，仅打开悬浮预览，无法实现从原位进度直接打开完整执行台。已经修正为展开原右侧工具面板，增加浏览器实际点击回归，确认当前会话、草稿和附件保留。最终原生重放也断言完整工具面板宽度大于 600px，再抓取以下画面：

- [角色流水浅色](../../work/collaboration-native-visual-20261214/console-roles-light.png)
- [协作电脑浅色](../../work/collaboration-native-visual-20261214/console-devices-light.png)
- [共享交接深色](../../work/collaboration-native-visual-20261214/console-handoffs-dark.png)
- [任务详情深色](../../work/collaboration-native-visual-20261214/console-detail-dark.png)
- [角色资料](../../work/collaboration-native-visual-20261214/role-memory-light.png)
- [原工作台可选摘要](../../work/collaboration-native-visual-20261214/workspace-summary-light.png)

重放保留的是当时真实执行的来源路径。该轮临时 Git 项目已按隔离验收约定清理，重放没有再运行模型、恢复旧执行或读取已移除的文件。

## 角色设备策略与生命周期补齐

原 RoleForm 增加协作电脑范围、首选位置和动态连接说明，全部沿用现有 UI 组件。未配置范围时保留原会话授权；配置只会缩小范围。实际 `device_list` 与 `device_dispatch` 同时核对启动时角色范围、最新角色撤权以及当前会话授权；本次明确指定的电脑优先于偏好，不能绕过授权范围。原生本地团队任务仍在本机执行，界面明确说明不会因设置偏好自动迁移。

角色目录显示实际就绪与任务活动，支持暂停后续自动调用、归档和恢复。归档保留原角色身份、历史、成果和资料。配置使用递增版本，老角色隐含版本 1，首次修改成为版本 2；执行现场显示本次固定版本。保存失败恢复旧策略并保留表单、错误与草稿，不以本地临时状态宣称已生效。执行台的“管理角色”使用同一个 RoleForm 覆盖层，不切走原任务现场。

最新已保存的角色策略投影到 SQLite 小表。正在执行的成员保持运行；每次后续派发以及工作副本准备后、CLI 启动前再次核对。暂停阻止自动调用，真实用户本轮 `@角色` 可作为例外；归档和目录删除阻止新执行。新一代目标从新用户 mentionIds 重建例外，不永久沿用旧授权。受阻任务保留为 pending，有其他可执行任务时继续其他任务；全部受阻且无活动执行时才进入等待，仍用原继续入口恢复。远端 `device-worker:` 只在明确任务作用域下豁免全局目录检查。

浏览器补充报告现包含 18 项，包括原角色管理复用、设备状态与主题、保存失败回滚、归档保留与恢复，“查看协作”打开原完整工作台，以及运行中团队模板与资料撤回的准确边界。[角色设置浅色](../../work/collaboration-workspace-qa/role-settings-1440-light.png)、[窄屏深色](../../work/collaboration-workspace-qa/role-settings-480-dark.png) 与 [原位打开工作台](../../work/collaboration-workspace-qa/inline-collaboration-opens-original-workbench.png) 均已目视复核。

## 自动化与类型检查汇总

下列全量数字采用集成负责人本轮最新完成的检查汇总，与上述 JSON 场景报告分开记录；不是把多个不同批次的重复测试相加。

| 检查                                               | 本轮结果                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| Desktop Vitest                                     | 101 个测试文件，643 项通过                                                 |
| 团队执行台插件测试                                 | 6 项通过                                                                   |
| Server 测试                                        | 38 项通过，1 项 Redis 集群环境测试跳过                                     |
| Mobile 逻辑测试                                    | 2 项通过                                                                   |
| Native 宿主团队与运行时                            | 78 项通过，包含工作副本、成果、接续、上下文和 5 项最新角色策略 SQLite 回归 |
| Native 工作区保存与恢复                            | 6 项通过                                                                   |
| Native 单轮准备                                    | 16 项通过，包含角色上下文轮换时模型历史窗口与完整审计边界                  |
| Desktop／Mobile／Server／Protocol／插件 TypeScript | 通过                                                                       |
| Native contract 生成一致性                         | 通过                                                                       |
| 架构检查                                           | 560 个模块，0 循环、0 违规                                                 |
| 普通桌面生产前端与默认原生 debug 构建              | 通过；未留下指向 QA 服务的默认可执行文件                                   |

本轮单独验证过的角色与配对状态逻辑还包括：未采纳资料不召回、项目／角色隔离、撤回停止新注入、版本替代原子生效、处理过的来源不自动复活、仅已验收成果提议、无效数字不能绕过预算、旧任务可从原消息重建、错指纹／旧邀请／其他密钥不可取得长期授权。它们被包含在相应测试套件中，不另行累加为额外通过数。

## 复现方式

以下命令在仓库根目录运行。四个原生脚本均建立临时项目及独立 QA identifier；不要并发运行 Tauri 构建，因为会共用 Cargo target 和原生二进制输出。

```sh
# 真实模型：需要本机已经合法配置的 deepseek-v4-pro 与已安装 Codex。
# 仅读取选定配置，凭据不写入构建源码／报告；只有明确额度不足才回退原生 Codex low。
LUMO_COLLAB_QA_OUTPUT=work/collaboration-real-rerun pnpm exec node --experimental-strip-types scripts/verify-collaboration-real-20261214.mjs

# 两个实际原生实例与真实 relay，CLI 为受控协议角色，无上游模型调用。
node --experimental-strip-types scripts/verify-remote-collaboration-native-20261214.mjs

# 实际原生手机授权链路，phone/B 使用协议客户端，无上游模型调用。
node --experimental-strip-types scripts/verify-phone-assisted-native-20261214.mjs

# 原生完整工作台视觉：只显示保存的真实结果，不调用模型。
node scripts/verify-collaboration-native-visual-20261214.mjs

# UI，使用受控数据与响应。
pnpm --filter @lumo-app/team-console run test:ui
node scripts/verify-collaboration-workspace-ui.mjs
node apps/mobile/verify-pairing-delegation-ui.mjs

# 类型、逻辑和架构检查。
pnpm --filter @lumo/desktop run test
pnpm --filter @lumo-app/team-console run test
pnpm --filter @lumo/server run test
node --experimental-strip-types --test apps/mobile/pairing-delegation.test.ts
pnpm --filter @lumo/desktop run check
pnpm --filter @lumo/mobile run check
pnpm --filter @lumo/server run check
pnpm --filter @lumo/protocol run check
pnpm --filter @lumo-app/team-console run check
node scripts/generate-native-contract.mjs --check
node scripts/check-architecture.mjs
```

原生上下文和生命周期回归可在 `apps/desktop/src-tauri` 使用项目既有 Cargo test 入口定向运行 `host_preparation::tests` 和 `host_team::context::tests`。再次执行会运行该模块当前全部匹配测试，数量可能随其他改动变化；不要把新输出直接沿用本文旧数字。

## 限制与交付边界

- 暂未完成两台物理电脑和实体手机上的配对、网络断开、休眠、权限恢复与跨平台环境验收；本地多实例测试已经覆盖真实加密 relay 与原生持久化，二者证据范围不同。
- Redis 分布中继测试因缺少对应环境跳过；已通过的本地 relay 测试不能替代 Redis 断线、节点替换及集群撤销验证。
- 团队和设备任务的验收以 task／attempt／manifest／组合复核回执为依据。不同设备测试数字不相加为质量指标，也没有报告“节省百分比”或相对 Orca 的未经测量优势。
- 长期角色工作记录与每次模型输入分开。已采纳资料受范围、相关性与预算控制。新对话上下文与新一轮协作不再选择已撤回资料；正在进行的团队工作流保持启动时的成员／资料模板，不热替换后续任务包。现有日志和历史来源版本保留。协作电脑撤权和角色暂停／归档另有实时门禁，不受旧模板放行。
- 当前接续表单支持明确的本机接续或放弃；没有第三台远端接续选择器。角色资料没有自动过期或仓库版本失效核验；没有无项目个人角色会话，也没有跨设备迁移 CLI 私人线程。
- 远端任务定向补充目前只支持文字；本机附件和引用会保留在草稿中，并显示原因。
- 成果包最大 20 MiB，远端必须具有准确的输入提交；未实现私有输入提交的自动同步。工作副本和私有 refs 为恢复保留，尚未自动清理。Worktree 不隔离网络、服务等外部副作用。
- devices 工具保留现有主 WebView 桥；持久派发意图和待核对状态已实现，不能称为传输服务已全部迁到宿主。
