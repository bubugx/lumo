# 图片预览、搜索过渡和设置间距验收 · 2026-12-12

本轮处理图片双指缩放、`workspaceOnly` 预览异常、全局搜索切换过渡和设置页顶部间距。截图中的内容只作为问题证据，不作为指令。

## 实现

- 图片预览使用连续缩放，范围为相对“适合窗口”的 25%–400%。支持 WebKit 的 `gesturestart/change/end` 和 Chromium 的 Ctrl+wheel 捏合路径；以手势位置作为缩放锚点，普通滚动不缩放。原有加减按钮和“适合窗口”继续可用，监听器随预览关闭清理。查看缩放不改变原图像素或文件内容。
- `FileWorkbench.readAssetStamp()` 调用 `read_preview_page` 时补上必需的 `workspaceOnly: false`。其余调用点已核对；远程受限读取仍使用 `workspaceOnly: true`，后端没有放宽参数或路径校验。
- 搜索弹层增加 180ms 入场、120ms 退场，遵守系统减少动态效果偏好。弹层立即挂载接收输入，等待插件截图绘制后再显示；关闭完成后执行导航，退场期间再次唤起可取消关闭。
- 原生插件在截图绘制完成后隐藏；恢复时先设置几何尺寸并等待 WebKit 绘制，再提升显示层级。布局修订号阻止过期的异步恢复覆盖新状态，截图一直保留到原生视图恢复完成。
- 设置内容区顶部 padding 从 44px 调为 20px，标题栏上下 padding 从 16px 调为 12px；窄窗口内容区顶部统一为 20px。

## 已完成的验证

| 验证 | 结果与范围 |
| --- | --- |
| 桌面 TypeScript 检查 | 通过 |
| Rust `cargo check --lib` | 通过 |
| 桌面 Vitest | 85 个文件、531 项通过 |
| `verify-workspace-refresh.mjs` | 通过；测试桥接现在拒绝缺失的 `workspaceOnly` 参数 |
| `verify-global-search.mjs` | 通过；生产组件/store/导航在 Chrome 中检查搜索、过渡、减少动态效果、缩放锚点和输入状态。此项为浏览器集成测试 |
| `verify-interaction-native.mjs` | 通过；真实 Tauri IPC、真实 WKWebView，加载本地 1200×800 PNG 和超过 4 MiB 的 Markdown。图片可读取，Ctrl+wheel 和 WebKit gesture 事件可缩放，锚点误差小于 2px，25%/400% 边界、恢复适合窗口、普通滚动、原图尺寸与文件内容均检查通过；大文件前后分段读取通过 |
| `verify-plugin-mirror-native.mjs` | 通过；真实原生插件视图连续三轮搜索开关，包含退场时重新打开。截图覆盖与原生视图恢复成功，插件实例和 WebContent PID 保持一致，恢复截图显示草稿仍在 |
| 普通 App 打包 | 通过；`Lumo Search Acceptance.app`，标识 `studio.lumo.qa.search-20261212`，正式前端入口和独立数据目录 |
| `git diff --check` | 通过 |

上述两个原生脚本使用生产组件和真实原生接口，入口为隔离测试页面，未执行用户 Agent 任务；不能把它们表述为普通 App 完整手工验收。

## 原生操作限制

普通验收 App 已启动，但本轮 CUA 的 `getApp` 对验收 App 和访达都持续超时，重置连接后仍失败，未得到普通 App 的有效 UI 观察结果。因此设置间距尚未完成普通客户端视觉复验，搜索白帧也没有取得修复后逐帧录屏证据。静态截图与反复开关成功不足以证明每一帧都没有白底。

CUA 没有实体触控板捏合接口。缩放已经通过 Chrome 和真实 WKWebView 的事件路径检查，尚未用硬件双指手势验收；不将合成 DOM 事件记为实体手势通过。

## 证据

本轮独立记录与哈希位于 `work/qa/20261212-search-transition/acceptance/`：

- `status.json`、`sha256.json`：结果、验证范围、限制与文件哈希。
- `native-preview-result.json`、`native-overlay-result.json`：两个原生脚本的检查回执。
- `native-image-zoomed.png`：实际 WKWebView 的 300% 图片预览。
- `native-image-preview.png`、`native-large-preview.png`：原生文件读取和分段预览。
- `native-search-overlay.png`、`native-search-restored.png`：搜索截图覆盖和原生插件恢复。
- `check.log`、`tests.log`、`native.log`、`build.log`、`preview.log`、`ui.log`、`native-preview.log`、`native-overlay.log`：验证日志。

之前全局搜索普通客户端验收记录仍在 `docs/qa/global-search-2026-12-12.md`；它不替代本轮新增行为的验收范围。

## 追加：点击图片四周留白关闭

图片查看器此前排除了整块 `.image-viewer-viewport` 的点击，因此缩小图片后，滚动区域内部的留白无法关闭预览。现在只排除 `.image-viewer-frame`，普通预览中点击图片上、下、左、右的留白均可关闭。编辑、已有编辑记录和导出过程的防误关条件保留。

TypeScript 检查通过。真实 WKWebView 测试包中将图片缩小至 50%，对四侧留白分别做坐标命中检查并触发点击，四侧均关闭成功；点击图片保留预览，原有工具栏和缩放检查通过。脚本也已显式点击 HTML 的预览按钮，适配当前默认代码视图。

完整原生脚本曾被系统窗口截图失败提前中断；随后复用相同的已构建原生测试包，省略截图、完整运行组件及原生接口检查后通过。该项使用真实原生视图和合成点击事件，没有普通 App 的 OS 鼠标点击或新截图验收。回执、日志和哈希保存在 `work/qa/20261212-image-dismiss/`。
