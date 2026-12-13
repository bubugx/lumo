# 客户端与插件 UI 一致性验收

日期：2026-12-12。范围：管理目录居中布局、公共表单和弹窗、操作错误通知、工作流结束节点，以及项目 / 会话整行拖拽排序。

本记录补充并更新 [上一轮管理页精修](client-management-polish-2026-12-12.md)。用户后续确认管理页应保持较窄的居中布局，因此旧记录中的 1120px 管理主体和 520px 搜索上限已被本轮 **760px 共用内容边界**替代。插件文档仍使用独立的铺满布局。

## 已完成

- Skills、MCP、规则、知识库、角色、插件、Agent、模型及从 Agent 导入使用相同的管理目录容器。内容最大宽度 760px，左右居中，窄窗口自动收缩；标题、搜索、列表和底部操作共用边界。
- 导入来源、目录选择、刷新、分类和提交操作统一为 32px。长导入列表内部滚动，提交区保留在列表外；名称和描述采用统一字号。
- 公共输入、选择器、普通按钮复用柔和主题背景、配对前景色和 7px 圆角；单行控件 32px，组合搜索内部输入 30px，普通复选框与单选框 16px。减少外部描边和黑框，保留操作按钮的键盘焦点反馈。
- 反馈弹窗使用 20px 内边距、12px 圆角、16px 标题，统一日志卡片、输入区和固定操作区；日期触发器、选择器、取消和提交均为 32px。
- 公共空态默认改为 Inbox SVG；知识等页面使用业务图标。内容空态使用 48px 图标容器和 30px 线性图标；欢迎、引导与桌面陪伴保留专用 Lumo 形象。
- 操作失败详细原因进入共享 Message，不再插入红色错误文案。需要恢复操作的读取失败使用中性提示和重试按钮；JSON 连续输入在离开编辑器时通知。保留执行历史、保存的失败详情和 Git 差异色等业务内容。
- `MessageFeedback` 支持组合文本；新增 `ErrorState`，在通知详细错误的同时保留恢复入口。已接入桌面预览、资源和设置、工作流、Design、需求、部署、Git、执行分析及团队相关界面。
- 工作流“完成工作流”和“停止工作流”增加完整块背景与 1px 主题边框。根因是插件公共层过宽的无边框规则；已移除 `.lumo-button` 全局强制透明边框，并把普通无边框规则限于实际操作控件，保留图节点和结构卡片的边界。
- Git 读取失败与托管列表失败保留中性恢复提示，详细错误使用 Message；移除恢复提示遗留的红色文字、背景和警告边框。
- 项目图标与顶部“项目”文字左边界对齐，移除排序手柄和对应占位。项目、项目内会话、固定会话及最近会话可直接拖动行排序；保留原分组规则和顺序持久化。拖动预览也移除原手柄的 18px 偏移。
- 拖动保留 5px 启动阈值、插入位置指示、自动滚动和取消处理；新建、固定、归档等操作按钮不启动排序。拖动结束不误触点击；行内按钮获得焦点后可用 Alt + 上 / 下方向键排序。

公共规则已写入 [Lumo UI 使用说明](../../packages/ui/README.md)，后续页面应复用该入口，避免各自定义尺寸和错误条。

## 实际渲染与交互证据

通过 CUA 操作真实生产前端 bundle。桌面原生边界和插件服务使用本地隔离夹具；DOM evaluate 仅用于读取布局、样式和当前文本，不改写应用状态。

| 场景 | 观察结果 |
| --- | --- |
| 管理目录 1728px | 内容宽 760px，主内容区域左右剩余空间各 360.5px |
| 管理目录 3440px | 内容宽 760px，左右剩余空间各 1216.5px，未向大屏拉伸 |
| 管理目录 1280px | 内容宽 760px，左右剩余空间各 136.5px |
| 管理目录 800px | 内容收缩为 543px，无页面横向溢出；导入来源行无溢出 |
| 导入页面 | 来源、目录、刷新、4 个分类与提交均为 32px；24 条 Skill 产生约 1380px 内容，在 418px 列表内滚动，提交按钮可见；分类全选 / 清空工作正常 |
| Skills 最终暗色构建 | 最大宽度仍为 760px，无页面横向溢出；组合搜索外层 32px、输入 30px |
| 反馈弹窗 | 实测宽 570px、内边距 20px、圆角 12px；选择器、开始 / 结束日期及底部按钮 32px，日志复选框 16px；浅 / 深主题文字可读 |
| 工作流结束节点 | 浅色背景白色、边框约 RGB(220,220,220)；暗色背景 RGB(36,36,36)、边框约 RGB(68,68,68)。两个终点均为完整圆角矩形 |
| 工作流保存失败 | 通过空节点指令触发，详细错误出现在 `.lumo-message-copy`；`.feedback.error` 数量为 0，画布网格 top 前后均为 54px |
| 项目对齐 | 项目文件夹图标左边界为 x=71px；顶部“项目”按钮左边界 x=61px、起始内边距 10px，文字同为 x=71px |
| 项目拖动 | 从行内容拖动 Lumo 到 AgentLens 后方，DOM 顺序改变，当前“验收会话”保持选中；最终生产构建再拖回前方成功 |
| 会话拖动 | 从行内容拖动“组件一致性检查”到“界面验收记录”后方成功；项目和会话顺序在刷新后均保留 |
| 键盘与普通点击 | Alt + 上方向键把已聚焦会话上移；普通点击切换会话，项目标题可独立展开 / 收起 |
| 拖动手柄 | 最终 DOM 中 `.sidebar-sort-handle` 数量为 0 |
| Git 读取失败 | 模拟连接中断后保留仓库内容，详细原因使用 Message；中性恢复区前景 RGB(179,179,179)、背景 RGB(32,32,32)；重试后恢复区消失 |
| 控制台 | 最终桌面、工作流及修正夹具数据路由后的 Git 验收页未观察到 error 日志 |

临时视口尺寸覆盖已清除。

## 构建与测试

- 9 个插件生产构建通过，插件 `check` 脚本通过；Git 在最终恢复提示样式调整后单独重建通过。
- 桌面最终 `pnpm --filter @lumo/desktop check` 通过，包含 `tsc -b` 和原生边界 TypeScript 检查。
- 使用真实桌面组件的最终 Vite 生产夹具构建通过。
- AgentPlay Viewer 定向测试 3 个文件、10 项通过：MessageFeedback、RunHealthView、SessionExplorer。其中新增测试覆盖组合错误通知、不插入行、不重复通知，以及重试按钮继续工作。
- Desktop 定向测试 3 个文件、11 项通过：project-groups、resource-scan、design-artifact。
- 最终 `git diff --check` 通过。
- 构建保留既有大 chunk 提醒；本轮没有把 UI 一致性任务扩展为编辑器 / 文档依赖拆包。

## Impeccable 人工复核

使用 Operate 模式：明确层级、紧凑密度、熟悉的控件、稳定的布局。按 craft floor 与 audit 的主题、交互状态、响应布局和实现一致性进行源码与实际渲染复查。此前 skill launcher 无法运行，本轮沿用直接阅读项目和参考文件的方式，未重试 launcher、自动 detector 或上传报告。

| 维度 | 人工评分 | 依据与范围限制 |
| --- | --- | --- |
| 可访问性 | 3 / 4 | 保留 ARIA、弹窗焦点语义和排序键盘替代；未进行完整 VoiceOver、200% 字体和系统增强对比度验收 |
| 性能 | 3 / 4 | 高频错误反馈不再插入工作流布局，已有内容保持；大 bundle 提醒仍存在，本轮未做性能基准 |
| 主题 | 3 / 4 | 复查共享控件、结束节点、反馈、Git 恢复区和管理页明暗状态；不代表每个自定义主题均穷尽测试 |
| 响应布局 | 3 / 4 | 管理页在 800–3440px 窗口验证，无所测区域横向溢出；未验证实体触屏拖动 |
| 实现一致性 | 3 / 4 | 公共组件、错误出口和结构边框规则集中维护；专业编辑器和历史业务状态保留专用表达 |
| 合计 | **15 / 20** | 当前验收范围内为 Good；不等同完整产品可访问性认证 |

本轮观察到的布局、边界和错误反馈问题已修正；上述未测项是覆盖限制，不视为已确认缺陷。未来可按 `/impeccable audit` 补充实体 WebView 与辅助技术验收，并以 `/impeccable polish` 复核。

Apple 参考采用跨平台原则：`layout.md › Visual hierarchy` 的 “Align elements to make them easier to scan, and use indentation to convey hierarchy”；`drag-and-drop.md › Best practices` 的 “Offer alternative ways to accomplish drag-and-drop actions”；`dark-mode.md › Best practices` 的 “Test your content to make sure that it remains comfortably legible in both appearance modes”。尺寸和密度选择是针对本产品桌面工具场景的设计判断。

未执行真实 Git 写操作、导入、反馈提交、SSH、部署或原生系统文件选择；本轮浏览器生产夹具验收不替代实体 Tauri WebView 的完整原生流程验收。

## 最终截图

- [侧栏整行拖拽与对齐 · 暗色](../../work/qa/workspace-polish-20261212/sidebar-row-drag-dark.jpg)
- [侧栏对齐 · 浅色](../../work/qa/workspace-polish-20261212/sidebar-row-drag-light.jpg)
- [工作流节点边框 · 浅色](../../work/qa/workspace-polish-20261212/workflow-blocks-light.jpg)
- [工作流节点边框 · 暗色](../../work/qa/workspace-polish-20261212/workflow-blocks-dark.jpg)
- [工作流错误通知 · 暗色](../../work/qa/workspace-polish-20261212/workflow-message-dark.jpg)
- [反馈弹窗 · 浅色](../../work/qa/workspace-polish-20261212/feedback-unified-light.jpg)
- [反馈弹窗 · 暗色](../../work/qa/workspace-polish-20261212/feedback-unified-dark.jpg)
- [Skills 居中布局 · 暗色](../../work/qa/workspace-polish-20261212/skills-centered-dark.jpg)
- [导入页居中布局 · 暗色](../../work/qa/workspace-polish-20261212/import-centered-dark.jpg)
- [Git 中性恢复与消息通知 · 暗色](../../work/qa/workspace-polish-20261212/git-recovery-dark.jpg)
