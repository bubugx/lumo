# 需求插件甘特图与编辑工具栏布局修复

版本：需求空间 0.2.1；日期：2026-11-15。

甘特图此前将没有持续时长的交付、评审等记录画成最小百分比宽度的条目，文字绝对定位在条内，导致窄块只显示半个字。现在将时间点画为菱形，旁边显示交付/评审/开发/测试；短时间条通过 CSS 容器查询外置文字，位于时间轴右半区时向左展示，长条内保留文字。时间点仍保持原时间坐标，点击定位活动的路径保留。时间轴网格使用 minmax(0,1fr)，避免内容撑大可用列。

编辑工具栏通过共享 DocumentEditor 新增的可选 toolbarContainer 插入宿主顶部区域，紧贴需求信息栏。它不参与正文滚动，标题与正文继续在各自滚动区域内展示。未传该属性的编辑器保持原布局。

## 验证

- 实际插件构建成功，插件已有测试 1 项、共享文档编辑器模型测试 3 项通过，桌面端类型检查通过。
- Chromium：1440、800、420px 下短条/时间点文字完整且位于时间轴内，包含右边缘反向文字；点击活动关闭展开窗口并定位记录。
- Chromium：正文滚动位置 0、400、1400 下工具栏与信息栏间距均小于 1px；工具栏“加粗”继续操作真实 Tiptap 编辑器。
- 原生 WKWebView：同一实际插件构建、隔离测试数据，时间点文字、活动导航及 0/400/1400 滚动下工具栏贴顶均通过。测试内容通过本机 HTTP 提供给 Tauri 原生窗口，不访问用户需求数据。
- 本机通过原生 install_plugin 安装 0.2.1，校验入口脚本及面板与源码构建字节一致。安装结果在 work/requirements-layout-2026-11-15/install/result.json。

截图及浏览器检查：work/requirements-layout-2026-11-15/result.json、chromium-gantt-1440.png、chromium-gantt-800.png、chromium-gantt-420.png、chromium-toolbar.png。

原生结果：work/requirements-layout-2026-11-15/native-result.json。复现命令：node scripts/verify-requirements-layout.mjs；增加 --native 使用原生 WebView。

确认会话及宿主命令均无执行中任务后，正常重启本机客户端载入新版插件。此次未发布 npm；安装和验证没有修改用户需求正文。本轮测试实例及私有测试二进制在验证后清理，保留截图、结果和复现脚本。
