# 面板拖动取消亮框与高亮线

日期：2026-12-13。根据用户截图，统一处理鼠标调整面板尺寸时的额外亮色边框、高亮分隔线与光晕。

## 调整

- 客户端 ResizeHandle、Git 分栏、Design 项目列表 / 画布侧栏、工作流右栏、需求右栏、团队执行台和执行分析时间线等拖动入口在鼠标操作时不主动获取键盘焦点；若此前由键盘聚焦，开始鼠标拖动时清除该焦点。
- 移除各处 hover / active / dragging 的额外亮线与光晕，保留正常的结构分隔线、拖动热区、鼠标光标及尺寸计算。
- 公共 UI 为激活中的可调整分隔条关闭 outline / box-shadow，避免宿主通用焦点样式叠加。
- 键盘焦点提示、方向键及原有 Home / End、双击、指针捕获与拖动清理逻辑保留。
- 需求侧栏存在两组重复 hover 规则，均已处理，避免后面的旧规则重新加回高亮。

## 实际验证

生产前端 / 插件构建配合隔离数据，通过 CUA 进行真实鼠标拖动与键盘操作；evaluate 只读 DOM 与计算样式。

- 暗色会话侧栏从 260px 拖到 300px，鼠标悬停在分隔条时背景透明、无 outline、无阴影，焦点不落在分隔条上。
- 键盘 ArrowRight 从 300px 调到 316px，focus-visible 和键盘焦点提示正常；随后鼠标拖回 300px，焦点与亮框不残留。
- 工具面板由 800px 调到 760px，分隔条及其高亮伪元素背景透明，鼠标焦点与 outline 均未出现。
- 文件列表由 230px 调到 270px，拖动后背景透明、无 outline。
- 工作流右栏由 340px 调到 380px；拖动前后结构线颜色一致，伪元素阴影为 none。
- 需求侧栏由 340px 调到约 383px；拖动前后结构线颜色一致，无 outline。
- Design 图层面板由 240px 调到 280px，零布局宽度的拖动热区仍有效，高亮伪元素透明，无 outline。
- Git 比较结果左列由约 454px 调到约 494px，分隔线颜色保持不变，无 focus / outline / 阴影。
- 浅色侧栏由 300px 调到 324px，同样无额外亮框。
- 客户端、工作流、需求、Design、Git 所测页面控制台均无 error。

桌面及相关插件类型检查、生产前端构建以及全部官方插件构建通过。团队执行台与执行分析横向拖动入口完成源码检查和构建验证，本轮未在带执行数据的横向面板里另行操作。

## 证据

- [UI 断言](../../work/qa/resize-handles-20261213/checks.json)
- [暗色客户端](../../work/qa/resize-handles-20261213/desktop-dark.jpg)
- [暗色侧栏局部](../../work/qa/resize-handles-20261213/sidebar-dark-detail.jpg)
- [浅色客户端](../../work/qa/resize-handles-20261213/desktop-light.jpg)
- [工作流](../../work/qa/resize-handles-20261213/workflow-dark.jpg)
- [Design](../../work/qa/resize-handles-20261213/design-dark.jpg)
- [Git 比较](../../work/qa/resize-handles-20261213/git-dark.jpg)

本轮未重新打包安装桌面客户端，未修改真实 Git、设计稿或需求数据。浏览器生产夹具验收不替代原生 WebView 的独立验收。
