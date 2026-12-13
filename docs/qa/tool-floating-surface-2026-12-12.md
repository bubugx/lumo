# 右侧工具浮窗铺满显示修复（2026-12-12）

## 问题与修复

工具浮窗原先用同一个比例缩放两个方向，并在原生插件和网页截图上使用 `object-fit: contain`。当展开视口和浮窗的宽高比差异较大时，截图会在内容区内再次缩小并居中，导致左右或上下大面积留白；使用覆盖式等比缩放又会裁掉部分画面。

修复集中在客户端共用的 `ToolSurface` 和镜像样式：保留工具的完整展开视口，分别按照浮窗内容区的宽、高缩放；原生截图填满对应区域。`ResizeObserver` 持续跟随浮窗实际尺寸，包括侧栏高度不足时被压缩的卡片。镜像状态同时清除插件容器的最小高度限制。

该策略优先完整显示并铺满浮窗，两个方向的缩放比例可以不同。展开后使用工具正常布局，收起和展开保持同一工具实例。

## 已通过验证

- 桌面类型检查：`pnpm --filter @lumo/desktop check`。
- `node scripts/verify-tool-mirror.mjs`：32 组插件/网页像素检查，覆盖四种展开视口和四种浮窗尺寸，验证四角颜色仍位于浮窗四角，完整画面没有居中留白或被裁掉；展开/收起保留 DOM 实例和未保存草稿。
- `node scripts/verify-plugin-mirror-native.mjs`：真实 macOS WKWebView，展开尺寸 360×640、1040×380、960×480；三轮收起/展开、执行概览高度变化、直接以浮窗打开均通过，截图四边贴合浮窗内容区，插件实例标识和 WebContent 进程保持不变。
- `node scripts/verify-interaction-native.mjs`：真实 macOS 网页镜像在 960×610、360×640、1040×380 视口之间切换并收起，画面四边均贴合浮窗；直接以浮窗打开也通过。本地 HTML 的样式、模块脚本和资源预览同时通过。验收脚本同步使用当前文件多标签数据结构及 Vite 构建，正确处理 Monaco 的字体和 Worker 资源。

原生插件结果与截图：`work/search-mirror-followup-20261115/native/result.json`、`mirror.png`、`summary-resize.png`、`restored.png`、`cold-mirror.png`。像素检查截图：`work/tool-mirror/mirror.png`。

原生网页结果与截图：`work/interaction-fixes-20261116/native/result.json`、`browser-mirror.png`、`browser-portrait-mirror.png`，完整运行日志为同目录下的 `verification.log`。

## 验证范围

真实原生镜像验证使用本机 macOS；Windows、Linux 未进行原生运行验收。修复位于客户端宿主，不需要修改插件包。
