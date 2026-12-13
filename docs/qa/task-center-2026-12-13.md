# 任务收件箱与手机任务中心验收

2026-12-13，本地实现与验收完成。追加调整后的完整链路最后一次通过时间为北京时间 14:32:30，12 项检查通过，页面脚本错误为 0。

## 验收环境

使用独立 Tauri 实例 `studio.lumo.qa.task-center`、真实 HostStore / SQLite、生产加密中继及 Expo Web 移动页面。隔离的 stdio 执行器经原生队列真实启动进程并返回确定结果；定时检查通过实际 `lumo_tools` MCP 网关发现并调用提案工具。测试不调用付费模型，也不操作日常工作实例中的任务。

桌面截图使用生产组件和固定只读数据，分别检查浅色、深色与接入说明。桌面新建、保存、清理和撤销另由完整链路在原生实例中验证。

## 功能链路

| 场景 | 结果 |
| --- | --- |
| 桌面创建、保存、清理、撤销 | 通过；操作真实组件及原生持久化。 |
| 外部来源 | 通过真实 OAuth PKCE、HTTP MCP 和 HTTP 提案路由；同一请求重投返回同一条待确认任务，没有直接执行。 |
| 定时检查 | 真实检查运行经 MCP 工具提交提案，保留 schedule 来源，后续工作等待确认。 |
| 明确输出目标 | 电脑与手机均提供“输出目标”；选择任务收件箱后追加结构化提案要求。真实检查夹具验证收到该要求后才调用实际 MCP 网关；普通计划指令不变。手机选择、保存和重新读取输出目标通过。 |
| 手机导航与说明 | 切换器视觉背景为 30px、触摸范围为 44px；定时任务排在收件箱前；待处理数量以底部任务图标右上角徽标显示；接入说明页面可打开。 |
| 手机清理和撤销 | 清理后可见撤销，撤销后任务返回列表。 |
| 手机补充和实施 | 手机经加密中继补充项目、说明，原生执行器完成运行，手机可以打开关联会话读取结果。 |
| 手机计划编辑保护 | 未保存修改时运行、启停禁用；刷新执行记录保留草稿。电脑更新同一计划后，手机旧版本保存被拒绝，电脑内容不被覆盖；显式重新载入可读到最新计划。 |
| 手机定时任务管理 | 编辑、暂停、启用、立即运行及读取交付结果通过。 |
| 响应式页面 | 390px 与 320px 均无水平溢出、无页面脚本异常；调整视口后等待布局稳定再截图。 |
| 防止重复启动 | 并发启动同一任务，只产生一次实际进程运行。 |
| 离线与重启 | 电脑离线时手机禁用写入；重启后重新连接，任务和执行结果保留，没有重复运行。 |

## 界面复核

手机任务中心的外层、页头、内容和底部导航使用统一背景；内容保持 16px 横向内边距。操作按钮约 30px 视觉高度，外层保留 44px 触摸范围。桌面任务行选择框与标题首行顶部对齐，加入几何位置断言。最新手机截图同时验证切换器缩小、顺序调整和右上角数量徽标。

电脑定时任务表单的“高级选项”中展示“输出目标”和可展开说明，定时任务页面提供完整接入说明入口；独立接入弹窗包含可展开的 HTTP 请求、插件调用示例及原有实际通道测试。手机接入说明提供相同入口类型和授权步骤。

独立交付审阅发现的两个手机计划问题均已修复，并加入完整链路回归：旧草稿不能借用自动刷新后的新版本覆盖电脑修改；运行、启停及刷新不会默默丢弃未保存指令。

修复后的独立复核结论为 `ship`，没有剩余的实质修复项。

## 自动检查

- 桌面与移动端 TypeScript 检查通过，Expo Web 构建通过。
- 6 个前端相关测试文件，共 115 项测试通过，包括新增输出目标派发、普通指令保持不变、非法目标拒绝及多端版本变化校验。
- 原生收件箱 5 项测试通过，包括持久化、并发、版本控制、原子启动与失败回滚；补充说明不会覆盖初始提案。
- 原生聊天控制 7 项测试通过，包括新增多行提案、幂等提交、授权撤销和不直接创建执行会话。
- 原生 MCP 工具 23 项测试通过，包括独立提案权限、项目范围与不自动执行。
- 相关新增组件、服务和验收脚本的 ESLint、Prettier 检查通过。
- 原生命令契约检查通过；架构检查无违规、无 JS/TS 生产静态导入循环。

## 复现与证据

```sh
pnpm --filter @lumo/mobile run build
node --experimental-strip-types scripts/verify-task-center.mjs
node scripts/verify-task-inbox-ui.mjs
```

运行报告：[result.json](../../work/qa/task-center/result.json)。执行进程证据：[turns.jsonl](../../work/qa/task-center/turns.jsonl)。脚本成功时会移除以前失败运行留下的 failure.json。

截图：[桌面浅色](../../work/qa/task-center/desktop-inbox.png)、[桌面深色](../../work/qa/task-center/desktop-inbox-dark.png)、[接入与测试](../../work/qa/task-center/desktop-integration.png)、[选择框对齐](../../work/qa/task-center/desktop-checkbox.png)、[手机收件箱](../../work/qa/task-center/mobile-inbox.png)、[手机详情](../../work/qa/task-center/mobile-detail.png)、[手机交付](../../work/qa/task-center/mobile-schedule-result.png)、[手机版本冲突](../../work/qa/task-center/mobile-schedule-conflict.png)、[320px 页面](../../work/qa/task-center/mobile-320.png)。

追加截图：[电脑输出目标](../../work/qa/task-center/desktop-schedule-output.png)、[手机输出目标](../../work/qa/task-center/mobile-schedule-output.png)、[手机接入说明](../../work/qa/task-center/mobile-integration.png)。

## 后续桌面界面调整

接入与测试已改为独立弹窗，四个 Tab 分别展示定时检查、外部 MCP / HTTP、聊天渠道和插件。任务列表与详情不因打开弹窗而移位。列表头部“全部来源”左侧提供 30px 刷新图标，空态中的文字刷新按钮移除。定时任务的输出目标及说明收进默认折叠的“高级选项”。

本批通过桌面 TypeScript、相关文件 ESLint / Prettier，以及生产组件浏览器验证。验证脚本实际检查刷新调用、图标位置和尺寸、弹窗前后列表几何位置、单个可见 Tab 面板、方向键 / Home / End、草稿和项目选择保留、关闭再打开保留输入、Escape 关闭及触发器焦点恢复、从定时任务页打开弹窗、输出目标默认隐藏并可在高级选项中操作，以及 900px 窗口无水平溢出。页面脚本异常为 0。

本批验证针对界面交互，真实外部通道与原生执行链路的证据仍为上面的 12 项完整验收。

最新弹窗截图：[定时检查](../../work/qa/task-center/desktop-integration-schedule.png)、[外部 MCP / HTTP](../../work/qa/task-center/desktop-integration.png)、[聊天渠道](../../work/qa/task-center/desktop-integration-chat.png)、[插件接入](../../work/qa/task-center/desktop-integration-plugin.png)、[窄窗口](../../work/qa/task-center/desktop-integration-narrow.png)。

后续搜索框调整复用公共 `SearchInput`，图标和输入区为同一控件，输入区填满刷新按钮左侧的可用空间，默认及悬停背景透明。验证脚本已补齐生产页面使用的公共控件样式；在该样式下确认输入区右缘与外层右缘一致、悬停时内外背景透明、点击最右侧空白区域可聚焦、输入可以实际筛选任务、深色模式背景保持透明，并重新通过既有弹窗与高级选项交互检查。截图：[悬停状态搜索栏](../../work/qa/task-center/desktop-search.png)。

按后续要求取消该搜索框聚焦时的外框；浅色和深色实际聚焦截图均通过，外层边框宽度为 0、阴影与轮廓为 none，输入与筛选正常。截图：[浅色聚焦](../../work/qa/task-center/desktop-search-focused.png)、[深色聚焦](../../work/qa/task-center/desktop-search-focused-dark.png)。

## 验证范围

本轮手机验证为浏览器触摸模式下的生产页面，未进行 iOS / Android 真机安装验收。微信、飞书等平台未使用真实账号凭据进行跨平台网络投递；聊天提案的本机接收、授权和回执逻辑由测试覆盖。MCP / HTTP 的真实鉴权与接收已在本机验证，外部部署后的网络入口仍需由实际客户端连通测试。

使用与接入说明见[任务收件箱指南](../task-inbox.md)。
