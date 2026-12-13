# 插件与文件查看器反馈修复复验

日期：2026-12-12。承接 [共享组件与 17 项反馈验收](./plugin-controls-refinement-2026-12-12.md)，记录随后新增的 Git、Design、工作流及文件查看器问题。采用 Impeccable polish / optimize 与 Apple Design 的控件一致性、层级、对比度原则，检查实际生产 bundle、计算样式和交互状态。

## 本轮结果

| 反馈 | 最终行为与验证 |
|---|---|
| 暂存、移出不再重复提示成功 | 保留即时列表更新和失败提示；取消暂存全部实测通知数量为 0，空暂存组隐藏 |
| 在编辑器中查看需要按钮样式 | 使用共享 secondary + loading，30px 高、浅色表面、柔和内描边，无黑色外框；只在差异 header 中显示一个入口 |
| 分支弹层太窄、名称省略 | 公共搜索选择器最小宽度 300px，受视口约束，名称换行；实测 300px，三个分支和新建分支选项可见 |
| 远端按钮只有 disabled，无加载状态 | 公共 Button / ToolIconButton 支持 loading / aria-busy；Git 拉取、推送、刷新、获取远端引用使用实际操作状态；实测拉取时显示“正在拉取上游更新…”，禁用重复提交，失败后恢复可用 |
| Git 失败提示冗长 | 错误分类为简短标题、恢复建议、默认收起的详细信息；模拟超时后显示网络 / SSH 建议，无原始日志堆叠 |
| Design 搜索框双层外观 | 改用共享 SearchInput；实际外框 32px、内部输入 30px，内部透明背景 |
| Design 两侧面板互斥、覆盖画布 | 移除窄布局互斥和 absolute 覆盖规则；面板为独立 flex 栏，均可展开，画布使用剩余宽度；ResizeObserver 保持画布中心；1280 / 960 / 390 下检查无面板相互覆盖或文档级溢出 |
| 导出与相邻控件高度不一致 | 顶部导出和“交给 Agent”统一为 32px；右侧保留所选区域 PNG / SVG 导出入口 |
| Design 操作时整体闪烁 | JSON 快照复用未变更节点和资源对象；拖动预览通过 requestAnimationFrame 合并；画布限制重绘范围。1300 个子节点画布打开、修改并保存成功 |
| 工作流设置空白过多 | 移除双层 padding，配置网格使用 14px 间隔，执行设置收紧边距并移除重复分隔线 |
| 工作流固定深蓝不适配宿主 | 品牌色、主要按钮使用宿主 accent / on-accent；实测当前宿主为中性灰 |
| Agent 编排像文字按钮 | 使用共享 secondary 表面和柔和边框；实测背景 #fafafa、边框 #e8e8e8、紧凑工具栏高度 30px |
| Design 首页空白顶部栏 | 未打开文档时不挂载 studio-header，实际数量为 0 |
| 文件查看器 header 缺失、空按钮和大间隔 | 只渲染有效操作，模式组按实际内容占宽；模式与后续操作间隔实测 6px，空按钮数量为 0 |
| 文件 / 变更与折叠按钮分两行 | 使用同一 sidebar-header；模式组与折叠按钮纵向中心均为 y=73，搜索框位于下一行 |
| 新开文件顶部闪动 | 加载期间保留同一组真实控件，仅调整 disabled；2.2 秒慢读取的 README 工具栏前后均为 x=808、y=48、241×39px、6 个按钮、0 个空按钮 |
| 文件树看不到 node_modules | 仅解除文件树中 node_modules 的显式排除，单层读取、按需展开；真实 Rust 用例覆盖根列表、包目录、路径边界。浏览器中可展开 node_modules / qa-package / index.js 并打开代码 |
| 暗色选中文件文字不可读 | 文件和模式选中状态使用成对 selection / selection-text；实测选中文件、代码、文件模式均为 #fff / #515151，图标继承文字颜色 |
| 文本文件首次打开应查看代码 | HTML、Markdown、普通代码默认 code；二进制文档、图片保留 preview；显式打开差异仍进入 diff。实测新开 HTML 为代码、iframe 数量为 0，README 同样默认代码 |
| HTML 预览一直加载 | 本地 Vite 就绪探测改为 no_proxy 直连 loopback，避免系统 HTTP 代理阻断本地服务；原有最长百次重试改为 15 秒启动时限，编译 500 即时失败；前端 20 秒兜底、错误重试和过期预览租约清理。浏览器点击预览后实际显示 Local HTML preview |

## 性能证据的解释

`feedback-performance.json` 的 1302 个节点（包含容器）中，单节点修改原本使 1302 个对象引用失效；快照协调后只有 1 个引用变化。一次 Node 测量耗时约 5.08ms。它证明缓存失效范围缩小，不代表 FPS、原生合成性能或所有闪烁均已获得原生录像验证。

## 检查结果

- Desktop TypeScript 检查通过；完整 Vitest **85 个文件、532 项测试通过**，包含文本默认模式新增用例。
- Design Node **31**、Git Node **6**、知识插件 Node **6** 项通过。
- Rust 文件树定向回归 **1** 项通过。
- Rust HTML 预览模块 **6** 项通过；新增模拟 Vite 返回 500 的用例先复现代理导致的超时，再在修复后全部通过，总执行约 0.50 秒。
- Git、Design、工作流、部署、知识空间、Requirements、Office、Team Console、AgentPlay 共 **9 个插件生产构建通过**；桌面实际 App 的验收生产构建通过。
- 最终 `git diff --check` 通过。

## Impeccable 人工复核与边界

本轮按状态、对比度、间距、控件尺寸、错误恢复、响应布局和高频更新检查。已观察到的本轮反馈问题均有对应实现和复验，未将页面截图当作原生应用完整端到端验证。

Impeccable launcher / detector 此前加载失败，遵循 skill 的不重试规则，以源码、实际 bundle、计算样式和人工截图审查替代。桌面原生控制连接此前持续超时；本轮文件查看器截图来自真实 App / 组件的浏览器验收环境，文件系统与原生边界使用隔离夹具。HTML loopback 服务和目录遍历使用真实 Rust 测试。OS 文件对话框、系统编辑器跳转和原生 WebView 中的最终显示未据此宣称完成验收。

HTML 服务和 node_modules 文件树涉及 Rust，运行中的桌面应用需要重新编译启动后使用新实现。

## 最终界面截图

以下截图由本轮生产 bundle 和隔离验收数据生成，未将测试数据写入产品源代码。

![文件查看器暗色代码与文件选择](../../work/qa/plugin-redesign-implementation-20261211/feedback-files-dark.jpg)
![HTML 显式预览](../../work/qa/plugin-redesign-implementation-20261211/feedback-html-preview.jpg)
![Git 工作区按钮与紧凑列表](../../work/qa/plugin-redesign-implementation-20261211/feedback-git-workspace.jpg)
![Git 远端操作加载](../../work/qa/plugin-redesign-implementation-20261211/feedback-git-loading.jpg)
![Git 错误与重试恢复](../../work/qa/plugin-redesign-implementation-20261211/feedback-git-error.jpg)
![Design 首页无空白顶栏](../../work/qa/plugin-redesign-implementation-20261211/feedback-design-home.jpg)
![Design 左右停靠面板](../../work/qa/plugin-redesign-implementation-20261211/feedback-design-docked.jpg)
![工作流紧凑配置与宿主主题](../../work/qa/plugin-redesign-implementation-20261211/feedback-workflow-light.jpg)

## 同日追加：暗色画布、菜单关闭、Git 标签与样式预览

后续收到四项反馈，本节记录对应的增量修复和复验，不替代前述原生环境边界。

- 流水线：公共按钮的透明边框规则覆盖了普通流程节点，暗色节点表面也接近画布背景。为流程图节点保留独立的语义边界与表面，选中态改为宿主 link 的柔和轮廓和浅色填充；连线与端口使用适合浅深主题的颜色，保留通过 / 返工的语义区分。实际暗色普通节点边界对比度 **3.22:1**、标题 **11.91:1**、说明 **5.61:1**、选中节点标题 **9.90:1**、普通连线对画布 **7.54:1**。浅色画布也已重新查看。
- 添加节点：原先 document 的冒泡 pointerdown 监听被画布捕获阶段的拖拽处理拦截。改为 document 捕获阶段监听，在画布处理手势之前关闭外部菜单；Escape 也在同一生命周期监听并恢复触发按钮焦点。实测菜单内搜索保持展开、点击画布关闭、Escape 关闭并聚焦“添加节点”，节点旁“＋”打开的菜单也可通过外部点击关闭。
- Git：激活标签原先从普通字重变为 600，自动宽度随文字变宽，导致标签和后续项目移动。所有状态固定为 500，选中反馈由颜色和背景表达；移除已有文字标签外层的重复 Tooltip，消除右侧再次出现“Agent 历史”提示。六个页面依次切换，所有导航按钮的 x / y / width / height / font-weight 均与切换前一致，tooltip 数量始终为 0。
- Design：未选中图层时应用样式按钮 disabled，通用禁用透明度将名称、色值和色块一起压暗。只对样式预览项保留 opacity=1 与正常文字颜色，同时保持原有禁用行为；名称 / 数值字号统一为 12px / 11px。实测未选图层时按钮仍 disabled、opacity=1、色块值与原始 HEX 一致，选中图层后恢复可应用。

本次三插件重新生产构建通过，Design / Git 共 **37 项 Node 测试通过**，`git diff --check` 通过；菜单与标签问题使用实际生产界面操作和 DOM 测量复验。Impeccable 继续采用上述人工回退审查，没有重试此前失败的 launcher。

![流水线暗色画布修复](../../work/qa/plugin-redesign-implementation-20261211/followup-workflow-dark-canvas.jpg)
![Git 暗色标签切换稳定](../../work/qa/plugin-redesign-implementation-20261211/followup-git-tabs-dark.jpg)
![Design 样式原色与清晰文字](../../work/qa/plugin-redesign-implementation-20261211/followup-design-styles-dark.jpg)
