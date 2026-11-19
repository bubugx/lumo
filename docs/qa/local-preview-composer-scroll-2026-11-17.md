# 本地预览、拖放与消息编辑回归

本次调整针对本地测试继续反馈的故障，版本仍为 0.1.38。

## 行为调整

- 历史消息编辑复用 `RichEditor`、`ComposerSurface` 和 `ComposerSendButton`，编辑宽度撑满消息列，保留原消息附件和上下文引用。
- 消息更多操作与复制、编辑、重试置于同一操作行。
- 历史区提前四屏触发补渲染，并以每批最多 12 条、256 KiB 文本的预算持续预备旧消息。插入旧消息前记录阅读锚点，已挂载消息不因滚动卸载。流式文本更新不再反复重置预备任务。
- macOS 原生拖放位置使用逻辑坐标，其他平台按 DPR 换算；监听主窗口的拖放事件。文件夹通过规范化目录引用传给 Agent，不作为普通文件读取。
- 浏览器支持绝对本地路径和 `file://`，非 HTML 文件复用现有 Markdown、代码、图片、PDF、Office 和媒体查看器。
- Vite 源码 HTML 入口启动项目已安装的 Vite CLI，直接传参，不执行包脚本、不安装依赖、不改项目文件；预览关闭时结束其子进程。普通 HTML 保持独立静态预览。

## 验证结果

- TypeScript 检查通过。
- 前端 66 个测试文件、425 个用例通过。
- 静态 HTML 原生 HTTP 测试 4 项通过，包括工作区外路径、隐藏产物目录、资源范围和关闭后撤销。
- Chromium 操作回归通过：就地编辑组件与宽度、消息按钮同行、附件与目录原生事件回调、分支、删除、产物折叠、子目录搜索。
- 321 条消息，4 倍 CPU 限速，持续输出下双向滚动：165 个帧间隔样本，P95 约 33.4 ms，97 次流更新；截图有文字，阅读位置保持。此结果不是所有硬件和任意历史规模均无卡顿的保证。
- 隔离的真实桌面 WebKit：静态 HTML CSS/JS 执行成功，Vite JSX 源码实际渲染成功，浏览器 `file://` Markdown 实际显示成功。
- 拖放回归调用原生事件监听回调；未自动执行 Finder 的物理拖放手势。

## 证据

- `work/deploy/screenshots/november-inline-edit.png`
- `work/deploy/screenshots/november-branch-drop.png`
- `work/local-preview-20261118/native/result.json`
- `work/local-preview-20261118/native/html-preview.png`
- `work/local-preview-20261118/native/vite-jsx.png`
- `work/local-preview-20261118/native/markdown-browser.png`
