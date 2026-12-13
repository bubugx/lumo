# 客户端管理页、插件图标与执行记录精修

> 后续调整：管理页宽度已按用户确认改为居中、最大 760px，搜索与列表共用内容边界。当前结果见 [系统 UI 一致性验收](system-ui-consistency-2026-12-12.md)；本页保留上一阶段的实施记录。

日期：2026-12-12。延续已有 Apple / Impeccable 方向，处理用户连续补充的执行记录密度、插件图标统一、定时任务历史折叠、插件文档布局、管理页面精修及大屏宽度约束。未修改真实任务、资源或远程配置。

## 完成的调整

- 执行记录摘要从 42px 改为 34px；展开区内边距改为上 8px、下 10px，标签间距 4px，输出行高 1.55。右侧完成 / 失败继续只显示 6px 绿 / 红圆点。
- 9 个插件共用 24×24、1.7px 圆角线条、透明底的 SVG 体系。执行分析、知识、部署、需求、工作流、Git、Design、团队执行台及办公室保留各自业务图形。导航、工具标签、已安装列表和官方市场共用同一资源；官方图标以 currentColor 随主题、hover 和选中状态变化。第三方图片继续按原资源显示。
- 定时任务使用“已展开的任务 ID”状态集合，初始为空；每张卡片独立展开，新增任务和首次出现执行记录也默认折叠。保留计数、aria-expanded、aria-controls 和键盘操作。
- 插件文档取消管理页的居中宽度限制，正文使用剩余空间；目录按钮左对齐并允许换行，长目录可独立滚动。窄窗口下内容无横向溢出。
- 角色、Skills、MCP、规则以及同类管理列表共用紧凑布局：主要控件 32px、组合搜索内部输入 30px、普通行 60px。统一行尾按钮、资源业务图标和暗色颜色；资源位置显示全局 / 项目及相对路径。筛选空态可清除筛选。
- 管理主体上限 1120px、搜索上限 520px。MCP 使用 auto-fill 列布局，卡片上限 520px；数据不足时保留列宽，大屏不会把少量卡片拉满整行。插件文档保留单独的铺满布局。

## 生产渲染复验

使用实际桌面 App / 组件生产 bundle，内存夹具隔离资源、定时任务及原生接口；操作通过 CUA 完成。按 Impeccable 的间距、主题、图标、状态和响应布局要求人工复核；此前 launcher 失败，未重试自动 detector。

| 场景 | 结果 |
|---|---|
| 3440×1440 MCP | 管理主体 1120px、搜索 520px，三个列轨道约 365.33px；两个卡片各占一列，无文档横向溢出 |
| 1280×900 MCP | 主体 977px、两个卡片各 482.5px，搜索高 32px |
| 800×900 MCP | 单列、卡片宽 520px，无文档横向溢出 |
| 角色列表 | 浅 / 深主题检查；前五行均 60px；搜索与分类均 32px；搜索“设计系统”剩 1 行，清除筛选恢复目录 |
| Skills | 五行均 60px；搜索 32px / 输入 30px，所有主要按钮 32px；搜索可过滤和恢复，编辑弹窗可打开、关闭，名称输入 32px |
| 规则 | 全局与项目位置可辨认；800px 窗口下行内容宽度与滚动宽度一致 |
| 定时任务 | 初始两张卡片 aria-expanded=false、表格 hidden=true；展开一张不影响另一张，Enter 可再次折叠 |
| 执行记录 | 五个摘要实际均 34px；展开区内边距 8px 16px 10px 38px、输出行高 18.6px；所有状态元素均无可见文字 |
| 图标 | 9 个已安装插件均使用共享 SVG mask；实际尺寸均 22×22，暗色前景 rgb(238,238,238)；导航和工具入口也使用同一组件 |
| 插件文档 | 1280px 窗口布局宽 977px，目录全部左对齐；800px 窗口正文可用宽与滚动宽均 343px，无文档溢出；目录跳转正常 |
| 控制台 | 最终界面验收未观察到 error 日志 |

## 构建与检查

- 桌面 `tsc -b` 最终通过。
- 实际桌面 App 的 Vite 生产验收构建通过。
- `commands-schedules`、`schedules-runtime`、`role-catalog`、`resource-scan` 四个测试文件，共 **70 项**测试通过。没有为样式数值添加镜像测试。
- 9 个 SVG 的 XML、viewBox 和线条规范检查通过。
- 官网复用共享图标的 Vite 生产构建通过。官网完整 `build` 的类型检查仍存在本轮未修改的 `DocsPage.tsx`、`Home.tsx`、`OrbitScene.tsx` 类型错误，详情保存在 `work/qa/workspace-polish-20261212/web-build.log`。
- `git diff --check` 通过。

本轮没有执行真实任务、连接真实 MCP 服务或使用原生 OS 文件选择器；浏览器夹具结果不等于实体 WebView 全流程验收。

## 截图

- [角色浅色](../../work/qa/workspace-polish-20261212/roles-compact-light.jpg)
- [角色暗色](../../work/qa/workspace-polish-20261212/roles-compact-dark.jpg)
- [Skills 暗色](../../work/qa/workspace-polish-20261212/skills-compact-dark.jpg)
- [规则暗色](../../work/qa/workspace-polish-20261212/rules-compact-dark.jpg)
- [MCP 标准窗口](../../work/qa/workspace-polish-20261212/mcp-compact-dark.jpg)
- [MCP 超宽屏](../../work/qa/workspace-polish-20261212/mcp-ultrawide-dark.jpg)
- [MCP 窄窗口](../../work/qa/workspace-polish-20261212/mcp-narrow-dark.jpg)
- [统一插件图标](../../work/qa/workspace-polish-20261212/plugin-icons-dark.jpg)
- [执行记录紧凑布局](../../work/qa/workspace-polish-20261212/history-compact-dark.jpg)
- [定时任务默认折叠](../../work/qa/workspace-polish-20261212/schedules-collapsed-dark.jpg)
- [插件文档布局](../../work/qa/workspace-polish-20261212/plugin-guide-dark.jpg)
