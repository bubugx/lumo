# 移动端消息控制标记与输入区验收

日期：2026-11-15。

- `lumo-team`、`lumo-goal` 是宿主执行协议，不属于可执行 HTML。移动端助手正文现在通过共享协议层的 `visibleAssistantText` 过滤已知控制块，包括流式传输中尚未闭合的控制块和标签前缀。宿主原始记录、执行状态、团队任务投影不变；未知自定义标签、用户消息和 Markdown 代码示例保留。复制助手消息同样使用可见正文。
- 团队任务、待执行队列、执行状态和输入框合并在同一个输入区容器。移除附着面板额外的 14px 水平缩进、独立卡片边框和底部间隔，使用分隔线保持层次。
- 消息列表底部新增 28px 渐变，不拦截触摸。回到底部按钮为固定在消息视口右下角的 44px 圆形箭头按钮，不占布局空间，不显示文本；保留无障碍名称。

验证：

- 移动端 TypeScript 检查和 Expo Web 正式构建通过。
- 3 项协议显示测试通过，覆盖完整控制块、逐字流式前缀、非法控制 JSON、前后正文、代码示例和未知自定义标签。
- `LUMO_LOCAL_RELAY=1 node scripts/verify-mobile-features.mjs` 通过；使用真实移动 Web 构建、加密中继和桌面状态投影验证控制标记过滤、团队面板与输入区边界对齐、圆形无文字回到底部按钮、历史阅读位置、横竖屏/平板布局、队列编辑、团队提问与暂停/继续等。
- 截图：`work/deploy/screenshots/mobile-attached-team.png`、`mobile-floating-latest.png`；日志：`work/qa/mobile-controls-features.log`。

交付：代码和 `apps/mobile/dist` 构建已完成。本次未部署远端移动网页，线上页面仍需发布新版后生效。
