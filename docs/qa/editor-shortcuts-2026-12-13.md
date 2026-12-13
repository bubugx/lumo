# 文件查看器编辑快捷键

## 修复

macOS 下原先仅给独立 Monaco 和扩展桥接包补充了 Ctrl+Z / Ctrl+Shift+Z，其他 Control 编辑快捷键没有别名。系统菜单的全选还会命中 Monaco 隐藏的 textarea，不能选中完整文件。原生 Code OSS 的 Ctrl+V 经过异步扩展命令时，WebKit 剪贴板读取失去用户手势，导致无响应。

- 独立 Monaco 的普通编辑器及 diff 两侧统一支持 Ctrl+A/C/X/V/Z、Ctrl+Shift+Z、Ctrl+Y、Ctrl+S、Ctrl+F、Ctrl+H。macOS 原有 Command 快捷键保留；Windows/Linux 沿用 Monaco 原生 Control 绑定。全选和复制允许只读；修改命令要求可写和编辑区焦点。
- 独立 Monaco 的 Ctrl+V 优先尝试浏览器原生粘贴，失败时读取剪贴板并通过 Monaco 的 paste 操作写入，保持撤销历史。异步返回前核对编辑器焦点、文档实例、版本和选区，避免把文本写入已切换的文件。没有使用依赖工作台服务的 standalone paste command。
- 文件保存按钮与 Ctrl/Cmd+S 共用同一保存函数、权限检查、错误反馈和重复提交保护，读取最新内容，保留保存后撤销能力。
- 扩展桥接包同步补充 Control 编辑绑定。macOS 原生全选菜单与撤销菜单一样转交 Monaco 的模型操作，普通输入框和查找框保留 WebKit 行为。
- macOS 的 Ctrl+V 在原生编辑器容器持有焦点时转交当前 responder 的 paste:，保持系统粘贴的用户手势。只处理该编辑器容器内的按键；不改终端的 Ctrl+C/Ctrl+V 语义。

## 验证

`node scripts/verify-editor-tools-ui.mjs` 通过：Ctrl 和 Command 全选、真实剪贴板复制/剪切、多行中文粘贴、粘贴撤销重做、快捷键保存、保存后撤销、查找替换，及 diff 两侧全选复制并禁止剪切粘贴。原有草稿、文件/差异切换、静默刷新、终端、侧栏、浮层等回归也通过。

`node --test scripts/tests/editor-webview-layout.test.mjs` 4 项通过，包含原生编辑菜单对全选/撤销/重做的路由，普通输入框和 Find 输入排除，以及现有布局/hover 检查。修正了原布局测试跨两次 evaluate 留出中间动画帧的竞态，未变更产品布局行为。

真实 macOS Tauri / WKWebView / Code OSS 专项通过：Command 和 Control 两套全选、原生系统剪贴板复制/剪切、中文多行粘贴、撤销/重做、保存、查找，以及 Ctrl+Y 和 Ctrl+H 替换。测试通过 AppKit 按键事件、实际系统菜单、当前 responder 的原生粘贴和独立扩展宿主验证；未用文本赋值代替编辑操作。复制使用约 12KB 的完整文件，避免只覆盖隐藏 textarea 中的短片段。结果存于 `work/editor-shortcuts-qa/native-result.json`。

TypeScript（前端及原生脚本）、修改范围 ESLint、Prettier 与 diff 空白检查通过。原生 macOS 调试构建通过。

日志：`work/deploy/editor-shortcuts-{ui,native,types,lint,layout-tests,format-check}.log`。

需要重新编译并重启 Desktop 才能加载原生菜单、按键处理及桥接包。Windows/Linux 未做真实原生剪贴板验收。
