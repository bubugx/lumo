# 移动端搜索推入与键盘返回布局验收

日期：2026-11-15。线上部署于北京时间 16:42 完成，16:43 完成公网复测。

## 问题定位

用户录屏为 iOS Safari。搜索框字号 15px 低于 Safari 聚焦自动缩放阈值；原搜索入口直接卸载会话抽屉并替换主页面，没有推入动画。取消立即重新挂载抽屉，抽屉 height/maxHeight 来自 RN Web 的 useWindowDimensions，而 RN Web 的 Dimensions 使用 visualViewport.height × scale，键盘未收起时会返回缩小的高度，导致抽屉先半屏、后全屏。

## 修改

- 独立 MobileSearch 页面与会话抽屉共用同一个 Modal。进入时横向推入 240ms，退出时横向移出 180ms；只动画 translateX，遵循系统减少动态效果。
- 搜索框使用 16px 字号，并用 preventScroll 聚焦，避免浏览器为已平移的输入框滚动页面；保留点击搜索后的输入聚焦。
- 搜索期间保留来源页面和原会话抽屉，包括列表滚动状态。抽屉在搜索层下不可交互、对辅助功能隐藏；退出动画结束后恢复交互。取消、浏览器返回和打开搜索结果均正确退出搜索层。
- Web 抽屉及搜索外层使用布局视口高度，不跟随键盘的 visualViewport 收缩。只有搜索结果可见区域跟随键盘调整；会话抽屉关闭键盘避让，返回时主动 blur 和 dismiss。
- 横竖屏和宽屏位置随布局视口更新，搜索页与应用最大 720px 宽度及左右边界保持一致。

## 验证

- 移动端 TypeScript 检查、Expo Web 生产构建通过。
- 搜索专项在本地生产导出和真实公网页面均通过，逐帧验证推入/退出过程宽度不变；模拟键盘可视高度 440 → 560 → 690 → 852 的过程中，抽屉每一帧均为 852px，顶部保持 0；退出开始后输入框不再聚焦。覆盖反复打开、取消、浏览器后退、保留滚动、减少动态效果、横竖屏居中。
- 移动端整体功能回归通过，包含真实生产导出、隔离桌面状态适配器及加密中继：会话/项目搜索、筛选、刷新恢复、打开搜索结果、103 条历史消息、多角色历史、附件、任务队列、团队确认和暂停恢复、阅读位置保持等。
- 标准部署再次执行全仓检查及测试，桌面 61 文件 / 395 项、AgentPlay Viewer 26 文件 / 362 项通过；服务器 1 项 Redis 依赖测试按既有配置跳过。
- 线上 60 项站点检查通过，包括 API/管理员认证、六插件元数据及真实包校验、设备配对加密中继、官网/管理台/移动 Web/iOS 入口和二维码。未变化的客户端安装包没有再次下载，本次站点报告 downloadChecksSkipped=true；移动 Web HTML 和 JS 已真实下载并逐字节/摘要核对。
- 公网 JavaScript 包：`/_expo/static/js/web/index-7184a1f5a7775ed30528ffa1ed6c4315.js`，991352 字节，SHA-256 `9d80e92a308dd70adc3dfc8f41414dc24bfeba7612f3b3e0ac50b94826f89945`，与本地验收构建完全一致；浏览器无运行时异常。
- 当前环境的 Playwright WebKit 报 PushAPIEnabled 协议设置不兼容，未计为通过；本轮键盘行为验证使用 Chromium 的可视视口变化模拟，未在实体 iPhone 上验收。

## 部署

当前版本目录：`/opt/lumo/releases/20261115T084136033Z`；上一版目录：`/opt/lumo/releases/20261115T081042774Z`；数据库备份：`/opt/lumo/shared/backups/lumo-20261115T084206Z.sqlite`。入口：https://lumo.org.cn/mobile/ 。本次发布移动 Web，未重新发布 Android 或桌面安装包，也未改动插件版本。

复测入口：`scripts/verify-mobile-search.mjs`、`scripts/lib/verify-mobile-search.mjs`、`scripts/verify-mobile-features.mjs`。日志、逐帧几何、线上资源校验、截图及发布结果在 `work/mobile-search-20261115/`。
