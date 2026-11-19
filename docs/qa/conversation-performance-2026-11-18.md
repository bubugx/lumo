# 长会话性能修复与验证（0.1.41）

## 复现与根因

此前轻量用例没有覆盖长工具输出与大量 GFM 正文混合的会话。新增压力场景：4 个会话，每个 180 条消息；Agent 消息含约 25 KB 工具输出以及反复出现的表格、代码块正文。以 4 倍 CPU 限速切换会话，同时每 100 ms 更新当前回复并在输入框打字。

确认的开销包括：

- 历史窗口曾通过定时器自动展开，即使没有向上阅读也不断增加消息 DOM。
- 消息挂载、切换及流式更新时，Markdown 在主线程重新解析；相同历史正文没有共享解析缓存。
- 已完成消息的产物列表每次挂载重新请求，缺少查询去重与并发限制。
- Tiptap 每次事务默认触发 React 更新，包含不改变正文的光标操作。
- `update` 虽声称导航为临时状态，实际因 `activeSession` / `activeWorkspace` 存在于持久化初始状态中，仍在切换 400 ms 后触发全量 `save_state`。这会将整份消息历史经桌面 IPC 序列化。

## 修复

保留 React，直接移除以上同步开销。Markdown 使用 Worker 解析，按原有 CommonMark/GFM 语义生成树，再使用原有产物链接组件；缓存解析与 JSX 结果。Worker 忙碌时先呈现完整可读正文，流式输出保留已排版前缀。过时且无人订阅的流式版本不进入解析队列。

Worker 生产构建特别选择不依赖 DOM 的实体解码入口。仅运行 Node 单元测试无法发现默认 browser export 的 `document.createElement` 依赖，因此浏览器验收必须等待真实表格和代码块出现。

首屏按条数及字符数控制历史窗口，仅接近顶部时提前加载历史，已读历史保持可访问。使用 `content-visibility` 降低离屏布局成本；滚动测试覆盖向前展开锚点及新输出时保持阅读位置。

异步排版后上方消息高度变化曾造成可见阅读位置偏移，已在滚动容器中记录实际可见消息的偏移，并在尺寸变化时恢复。通过二分定位可见消息避免每次滚动测量全部历史；浏览器已完成原生锚定时偏移为零。最终滚动测试（真实 Worker 排版）帧间隔 P95 约 33 ms，最慢一帧约 350 ms：没有观察到截图白屏或阅读锚点跳动，但仍存在长帧，不能称为全程稳定 60 FPS。

产物查询使用 30 秒缓存、相同查询去重和最多两个并行 IPC；编辑器关闭每事务无条件重渲染。导航以独立、小量、版本化的 localStorage 信息保存，恢复时校验会话及项目仍存在。消息、执行游标和显式保存仍使用既有持久化及恢复流程。

## 结果与口径

4 倍 CPU 限速修复前：自动化切换约 906–1243 ms；输入响应 P95 155 ms；最长观察到的主线程长任务 800 ms。最初无需滚动即可自动增长至 88 个消息节点。

修复后最终一次测量：自动化切换 434–498 ms，页面内部点击至正文提交后两帧为 219–320 ms；输入响应 P95 39.0 ms；最长观察到的主线程长任务 250 ms，初始消息 DOM 24 条。自动化切换包含 Playwright 查找、点击及等待绘制的成本，不等同于页面事件自身耗时。报告保存在 `work/deploy/screenshots/heavy-before.json`、`heavy-after.json` 及对应 CPU profile。

此前开发过程的一组约 20 ms 输入数据使用了 Worker 启动失败后的纯文本回退，不能作为完整排版结果；最终以已通过表格、代码块真实显示断言的测量为准。

相同负载在正常 CPU 速度下：自动化切换 136–186 ms，页面内部点击至正文提交后两帧为 55–108 ms，输入响应 P95 8.4 ms，最长观察到的主线程长任务 67 ms。报告见 `work/deploy/screenshots/heavy-normal.json`。

已验证：桌面端 438 项测试、全仓类型和架构检查及全仓测试、会话功能浏览器完整验收、321 条历史的快速双向滚动/4 倍 CPU/持续输出/锚点与截图正文检查、Worker 实际排版和 URL 安全回归。导航测试保证切换不调用 `save_state`，修改消息仍正常保存。

这些结果证明目前的主要瓶颈来自工作量安排和状态持久化路径，尚无证据需要迁移到 Vue 3。压力测试使用 Chromium 与模拟桌面桥接，不能视为真实 WebKit、磁盘、CLI 并发情况下的延迟保证。新客户端仍需本机体验确认；全量消息保存本身及极大单条消息的布局仍有进一步优化空间。

## 复现命令

```sh
pnpm check
pnpm test
LUMO_HEAVY_PERF=after node scripts/verify-conversation-fixes.mjs
LUMO_PERF_CPU=1 LUMO_HEAVY_PERF=normal node scripts/verify-conversation-fixes.mjs
LUMO_SCROLL_QA=1 node scripts/verify-conversation-fixes.mjs
node scripts/verify-conversation-fixes.mjs
```

浏览器验收共享输出目录，应顺序执行，避免构建清理正在使用的 Worker 文件。

## 安装交付

macOS ARM64 0.1.41 已编译，代码签名、更新包签名、签名版本及篡改拒绝验证均通过。已替换 `/Applications/Lumo.app`，安装二进制与此次构建逐字节一致。旧安装备份为 `work/local-app-backups/Lumo-before-0.1.41-20261118T143605Z.app`。没有终止当前正在运行的进程，退出并重开后使用新版本。

产物为 `work/artifacts/Lumo-0.1.41-mac-arm64.zip`，SHA-256：`c1df77c53e44a7e844d1167315343d28c6bfd84c3f774ea8abe691810d514894`。服务器 SSH 仍返回认证失败，因此此版本尚未部署服务器。
