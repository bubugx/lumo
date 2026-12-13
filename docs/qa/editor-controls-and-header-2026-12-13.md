# 文件查看器按钮、撤销与顶部连续显示

## 问题与修改

- 未保存状态使用关闭按钮原位置的绿色圆点；悬停或键盘聚焦文件标签时恢复关闭图标。标签宽度不变，未保存关闭确认保留。
- 独立 Monaco 在 macOS 补充 Ctrl+Z / Ctrl+Shift+Z；原生 macOS 编辑菜单把代码区撤销交给 Monaco 的模型历史，普通输入框与查找框沿用 WebKit 原有行为。扩展编辑器桥接包同步注册 Ctrl 撤销/重做快捷键。
- 原生 hover 按编辑区/侧栏可见边界限制大小并修正位置，避免被原生视图遮罩裁切。独立 Monaco 将 overflow widgets 放到 document.body，避免被内部 overflow 容器裁切。hover 监听只在浮层相关变化时安排布局。
- 文件列表折叠时只显示展开按钮，布局调整按钮在展开后恢复。
- 修复扩展工作台的“代码”按钮没有操作且始终选中的问题；独立查看器和扩展查看器的代码/差异/预览状态同步到同一文件标签。
- 原生插件详情占用当前编辑组时，点击当前文件标签、代码按钮或文件列表中的当前文件，可以重新激活既有文件。保持文件 ID 和原生工作台，不重新加载页面。
- 无文本差异时隐藏代码/差异切换；Markdown/HTML 的代码/预览能力保留。加载阶段优先使用已经取得的 Git 变更状态，避免模式按钮先消失再出现。
- 顶部工具栏由 header 持有一个持续挂载的实例，当前文件只更新按钮数据。切换文件、切换编辑器宿主时不再移除整组工具栏。diff 排版、对齐与颜色保持原有实现。

## 验证与证据

- `node scripts/verify-editor-tools-ui.mjs`：Ctrl/Cmd 撤销重做、保存后撤销、绿点及 hover、干净文件隐藏入口、草稿及同一文件标签保留、插件面板打开时返回代码、重复激活当前文件、折叠侧栏、终端和无闪动回归。
- 上述交互测试刻意给文件读取增加 250ms 延迟，连续切换多个差异文件，逐帧断言同一工具栏、同一代码/差异按钮、固定工具栏宽度；同时监听 DOM 移除，保证没有将工具栏或模式按钮拆除。
- `node --test scripts/tests/editor-webview-layout.test.mjs`：3 项通过，覆盖 CSS anchor 兼容、边缘 hover 翻转及滚动、原生编辑菜单路由与输入框排除。
- macOS ARM64 真实 Tauri / WKWebView / Code OSS 验证：连续差异文件切换采集 42 帧，工具栏、模式按钮与宽度均保持稳定；扩展详情返回文件及代码按钮、草稿保留、页面 timeOrigin 不变、hover 标题与内容处于可见范围。此前独立原生按键验收已通过 Cmd/Ctrl 撤销与重做。
- TypeScript（含 native scripts）、修改范围 ESLint、Prettier 与 diff 空白检查通过；原生调试构建通过。

日志位于 `work/deploy/editor-{undo-ui,hover-native,hover-layout,check,lint,format-check}.log`。交互截图位于 `work/editor-tools-ui/`，最新原生结果与截图位于 `work/editor-extensions-native/`，此前成功的原生按键结果保留在 `work/editor-undo-hover-qa/native/result.json`。

## 验证范围

原生按键的重复测试曾被前台焦点、系统输入法组合输入和测试期间的外部键入干扰，相关失败日志保留；不将这些重复失败作为成功结果。最新原生面板/hover 验收单独跳过合成按键，避免输入干扰影响其他结论。部分系统窗口截图受 macOS Space 状态限制；原生 WebView 直接截图和 DOM 几何检查仍可执行。

Windows/Linux 未做原生界面验收。本轮涉及 Rust 菜单和原生注入脚本，需要重新编译并重启 Desktop 调试进程才能加载全部修改。
