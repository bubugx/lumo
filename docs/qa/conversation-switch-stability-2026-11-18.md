# 会话切换抖动与定时任务间距（0.1.42）

用户录屏中，切换后正文与产物区域发生短暂位移。新增逐帧回归：三个已完成会话，每个 60 条消息，包含 GFM 表格，末条回复含三个交付文件；先加载所有会话，再反复切换四次，每次采样 400 ms。

修复前每次切换产物卡片都会短暂归零，测试夹具中的消息底部位置变化及底部间隙最大均为 511 CSS px。根因是 `MessageArtifacts` 挂载总从空列表开始，80 ms 后才读查询结果，即使查询本身已有缓存。内容尺寸变化后 `ResizeObserver` 又等待下一帧才修正底部位置。近期消息的 `content-visibility` 占位布局也需要额外校正。

修复包括：

- 查询缓存保留已解析的产物结果，挂载首帧直接显示；超过缓存有效期后也保留已验证卡片，在后台刷新期间不清空。
- 跟随底部时，在 `ResizeObserver` 绘制前直接修正位置；阅读旧消息时仍保持原有阅读锚点。
- 最近 16 条消息使用真实布局，较早消息继续使用离屏布局优化。
- 将定时任务的重复频率、执行时间及星期/月日期放入同一组，去掉字段底部、外层栈和星期选项叠加的间距；时间行至星期选项实际为 8px。

修复后四次切换采样中，产物卡片始终为 3 个，底部间隙及末条消息底部位置变化均为 0。该结果针对上述浏览器夹具，不是对所有客户端数据与异步刷新情况的绝对保证。冷会话仍可能从完整正文异步完成 Markdown 排版。

验证：

- 桌面端 439 项测试通过，新增过期产物缓存刷新期间保留卡片的测试。
- 全仓类型与架构检查通过。
- 321 条历史连续加载、快速双向滚动、持续输出及阅读锚点测试通过。
- 4 倍 CPU 限速长会话测试通过：自动化切换约 306–571 ms，输入响应 P95 33.7 ms。
- 定时任务每周/每月切换、保存与下一次执行时间回归通过，实际星期选项间距断言 6–10px，截图已核验。

```sh
LUMO_SWITCH_STABILITY=before node scripts/verify-conversation-fixes.mjs
LUMO_SWITCH_STABILITY=after node scripts/verify-conversation-fixes.mjs
LUMO_BATCH_QA=1 node scripts/verify-conversation-fixes.mjs
LUMO_SCROLL_QA=1 node scripts/verify-conversation-fixes.mjs
LUMO_HEAVY_PERF=after node scripts/verify-conversation-fixes.mjs
```

浏览器验收共用构建输出目录，应顺序执行。截图为 `work/deploy/screenshots/schedule-repeat-compact.png`；逐帧记录为 `switch-stability-before.json` 与 `switch-stability-after.json`。

## 本地交付

0.1.42 macOS ARM64 已编译并替换 `/Applications/Lumo.app`。代码签名、更新签名、签名版本及篡改拒绝验证通过，安装后二进制与此次构建逐字节一致。旧安装备份为 `work/local-app-backups/Lumo-before-0.1.42-20261118T145554Z.app`，当前运行进程未被关闭，需要退出重开。

本地安装阶段的安装包：`work/artifacts/Lumo-0.1.42-mac-arm64.zip`，当时 SHA-256 为 `748505cd45a9fdd15b2e5872e6fdcc82b454477c56598f22d6bc88e089b10e35`。后续用户恢复 SSH 后已重新打包并发布服务器；公网产物及校验记录见 [客户端发布验证](client-release-0.1.42-2026-11-18.md)。
