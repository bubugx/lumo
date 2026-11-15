# 搜索返回闪烁与原生插件镜像回归验收（2026-11-15）

## 修复范围

- 移动 Web：搜索退出动画保留在同一个已裁切的导航表面，关闭后保留屏幕外的搜索层，避免动画最后一帧卸载图层。返回前关闭输入法，结束后把焦点移到会话列表标题，屏幕外保留层设为 inert，阻止聚焦重新唤起键盘；退出使用减速曲线。保持上一轮的 16px 输入字号与布局视口高度修复。
- 桌面 macOS：原生插件是主页面 DOM 之外的 WKWebView，DOM 的缩放和 overflow 不会裁切它。镜像状态把原视图保留在主工作台后方，以实际画面的内存截图等比呈现在浮窗中，串行刷新，不重建插件实例。浮窗随 DOM 排版，避免原生视图向上越界覆盖执行概览。
- 插件镜像完整显示原画面，保留宽屏排版；冷启动直接进入浮窗时也按完整工具视口初始化。
- 修复位于客户端宿主，无需重新发布设计稿 npm 包。

## 已通过的验证

1. `pnpm --filter @lumo/mobile check` 与桌面类型检查；部署过程中的工作区检查和测试。
2. `scripts/verify-mobile-search.mjs`：真实生产导出页面，搜索推入与返回、模拟键盘 440→560→690→852px、字体与缩放、全高列表、浏览器返回、焦点转移、保留列表滚动位置、减少动态效果、横竖屏。特别比对搜索退出期间已经露出的列表区域与退出结束后的 PNG，像素一致。
3. `LUMO_LOCAL_RELAY=1 node scripts/verify-mobile-features.mjs`：使用加密中继的完整移动端回归，包括 103 条多角色历史消息、分页、队列、群聊、附件和工具折叠。
4. `scripts/verify-plugin-mirror-native.mjs`：真实 macOS WKWebView、生产 PluginHost/ToolSurface/CSS；三次收起/展开保持相同实例标识与 WebContent PID，草稿保留；截图持续变化；概览高度变化时镜像仍在下方且全部像素处于卡片内；冷启动镜像尺寸正常。
5. `scripts/verify-tool-mirror.mjs`：原有 DOM 工具镜像在宽窄、竖向和压缩卡片中保持原始比例及实例。
6. 对线上 `https://lumo.org.cn/mobile/` 再次运行搜索专项，已通过。

证据：`work/search-mirror-followup-20261115/`。原生画面为 `native/mirror.png`、`native/summary-resize.png`、`native/restored.png` 和 `native/cold-mirror.png`，原生断言为 `native/result.json`，移动端专项结果为 `local-chromium-result.json`、`public-chromium-result.json`。

## 验证边界

未在实体 iPhone 上复测。本轮移动 Web 自动化使用 Chromium 和模拟 visualViewport 键盘变化；本机 Playwright WebKit 存在 `PushAPIEnabled` 环境故障，未计入通过。桌面镜像使用真实 macOS WKWebView 验证；原生截图后端当前仅支持 macOS，其他桌面平台保留原有渲染路径，未声称跨平台镜像功能已验收。

## 发布

移动 Web 已部署：`20261115T090903996Z`（补充关闭搜索层的焦点隔离），上一部署 `20261115T090254604Z`；最终数据库备份 `/opt/lumo/shared/backups/lumo-20261115T090938Z.sqlite`。

客户端 **0.1.34** 的 mac-arm64、mac-x64、windows-x64 已构建完成，三个构建的源码指纹一致：`705822bbb5700ac925985942a55610e616a62cbadfd39bfd31b3f5e7a269d836`。三个更新包的归档签名、签名版本和篡改拒绝检查已通过。Windows 为交叉编译构建，本轮未进行 Windows 系统运行验收。

本地 `/Applications/Lumo.app` 已覆盖安装到 0.1.34 并正常重启，Info.plist 的实际版本也已核对。签名校验通过，工作台报告就绪且无启动前端异常；13 个会话与全部六个插件的文件校验保持一致，详见 `install-result.json`。

服务器已发布三平台 0.1.34 下载包及签名更新。逐平台从公网下载更新包后，实际字节数、SHA-256、归档签名和版本签名均通过；从 0.1.33 可检测到 0.1.34，当前版本 0.1.34 请求返回 HTTP 204。证据：`publish-downloads.log`、`publish-update.log`、`update-feed-verification.json`。

综合公网验收 **68 项全部通过**（2026-11-15T09:19:48.899Z），未跳过安装包下载检查：官网、管理台登录与权限、全部六个插件目录/版本/npm 文件完整性、加密 WebSocket 中继、四种官网下载入口及实际安装包的字节数与 SHA-256、移动 Web 渲染及浏览器运行时错误检查。结果为 `public-verification.json`。
