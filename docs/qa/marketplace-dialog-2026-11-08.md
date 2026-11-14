# 插件安装与更新弹窗验收

插件市场的安装/更新操作改为独立 Radix Dialog。列表下方不再追加权限确认或下载进度卡片，列表高度不因操作变化。弹窗内显示插件名称、当前/目标版本、权限、版本说明、下载进度、错误重试及完成状态。

下载中可通过关闭按钮、Escape 或点击遮罩关闭弹窗，后台安装继续。列表对应按钮变为“查看进度”，再次点击重开同一任务，不重复派发。安装错误只在弹窗内显示；取消后可重试。成功后显示“安装完成”或“更新完成”，更新保留原启用状态。关闭时焦点返回列表入口；页面变化或组件卸载会关闭弹窗，避免残留 Portal。目录加载错误仍在列表区域显示，与安装错误分开。

## 真实界面验证

`node scripts/verify-marketplace-dialog-ui.mjs` 使用 Chrome、生产 React 组件和可控制的原生 IPC 夹具，验证：

- 独立 Portal 对话框，列表没有内联确认卡片；更新前后的版本与权限清楚显示。
- 键盘 Escape 关闭及返回原触发按钮；页面变化和卸载时正确关闭。
- 下载中关闭后重开同一任务，实际安装调用次数保持一次。
- 取消更新、连接失败、重试、完成及启用状态保留。
- 390 px 窄窗口、浅深主题、正文滚动和底部操作均在窗口内，无横向溢出。

结果 `work/agent-install-research/marketplace-dialog-ui-result.json`，时间 `2026-11-08T11:56:17.493Z`。界面脚本中的版本是专用夹具，不代表公开 npm 插件版本。

截图已实际查看：

- `work/deploy/screenshots/marketplace-update-dialog-light.png`
- `work/deploy/screenshots/marketplace-update-dialog-narrow-dark.png`
- `work/deploy/screenshots/marketplace-update-dialog-error.png`

## 实际桌面与下载

扩展 `scripts/verify-installation-native.mjs`，在隔离 Tauri 实例、实际 macOS WebKit 和原生 IPC 中验证弹窗确认、下载中关闭/重开、取消后重试、实际 npm 插件下载/安装及完成状态，同时回归 CLI 真实 npm 安装、更新、检测和移除。使用的包来自公开 npm，测试实例不替换用户安装的应用。

日志 `work/agent-install-research/marketplace-dialog-installation-native.log` 与结果 `installation-native-result.json` 均通过。

工作区最终检查、测试和构建日志为 `marketplace-dialog-workspace-{check,tests,build}.log`。完整 Rust 回归在本批原生安装修复后通过 **425 项，26 项显式忽略，0 失败**，后续本次弹窗只改动 React/CSS 和验收脚本；详见 `installer-audit-rust-regression.log`。

本记录不表示客户端、站点或插件已经正式发布；随整体任务最终验收和发布流程交付。
