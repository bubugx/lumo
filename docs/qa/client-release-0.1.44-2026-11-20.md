# 客户端 0.1.44 发布验收（2026-11-20）

已重新构建并通过既有服务器 SSH 发布 macOS Apple Silicon 客户端，下载清单与自动更新均已生效。

- 安装包：https://lumo.org.cn/downloads/Lumo-0.1.44-mac-arm64-a7baf1f641ba.zip
- 文件大小：19175396 字节。
- SHA-256：`a7baf1f641ba51cd2fd65ea8286bc2d3c8d46cfe8aa6608e723be845a22c6249`。
- 签名更新包以 `work/deploy/client-release-0.1.44/updates.json` 为准。
- 全项目 `pnpm check`、`pnpm test` 通过，桌面 71 文件、447 项测试通过。
- 安装应用 codesign 校验、更新包签名、签名版本与篡改拒绝验证通过。
- 公网安装包及签名更新包重新下载后大小与 SHA-256 一致。
- 0.1.38、0.1.42、0.1.43 能检测到 0.1.44；0.1.44 查询返回 204。
- 官网、管理台、移动端公网页面加载通过，无 JavaScript 运行时错误。
- 其他分发包保持 macOS Intel / Windows 0.1.38、Android 0.1.16；协作办公室仍为已发布的 0.4.0。

本次包含此前本地 0.1.43 的更新，以及执行中补充引导、分支选择器、定时交付链接、流式正文稳定性和空会话返回按钮修复。详细功能验收见 [11 月 20 日会话修复验收](conversation-guidance-links-streaming-2026-11-20.md)。本轮未替换本地正式安装，已安装 0.1.43 可通过应用更新获取 0.1.44。

完整公网验证、升级路径、签名报告及本次下载清单保存在 `work/deploy/client-release-0.1.44/`。
