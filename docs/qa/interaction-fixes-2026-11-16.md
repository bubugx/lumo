# 会话交互、工具镜像与移动端产物修复验收

目标版本：桌面端 0.1.36、移动端 0.1.16。发布日期与安装状态以发布结果为准。

## 改动与覆盖

| 用户问题 | 实现 | 验收证据 |
| --- | --- | --- |
| 拖入文件导入会话 | 输入框外框接受浏览器文件拖放与原生系统文件路径，显示释放提示；附件沿用大小、数量限制；切换会话后不把异步结果添入新会话 | `scripts/verify-interaction-ui.mjs` 两种拖放均只导入一次 |
| Skill/规则统一目录 | 原生和渲染端准备请求共同加载 `.lumo` 共享资源约定；资源扫描识别旧 `.codebuddy/skills`；导入按完整包内容复用，同名不同内容保留独立版本 | 原生 Skill 3 项、准备请求 9 项及跨语言语料一致性测试 |
| 停止消息编辑与重发 | `cancelled` 与 `error` 一样映射到对应用户轮次，恢复文本、附件、@ 引用与命令 | 历史索引测试、桌面停止消息编辑及附件还原交互验收 |
| 网页浮窗镜像 | macOS 使用原 WKWebView 的 PNG 实时采样，镜像不改变页面视口和缩放；布局监听在布局阶段清理，避免旧回调抢先写入小尺寸 | 原生 WebKit：1920×1180 画面、展开/收起、冷启动镜像；非 macOS 保留既有兼容路径，未宣称完成其运行验收 |
| MCP 工具列表 | 工具数量旁并列列表/刷新图标，列表在独立 Modal 内滚动 | 40 工具弹窗、卡片高度不变、只滚动 Modal 内容 |
| HTML 预览空白 | 原生独立 loopback origin 可使用脚本和同源能力，避免 opaque sandbox 下 localStorage 中断初始化；srcDoc 仍保持隔离 | 真实 WKWebView 先复现 storage 失败，再验证本地 CSS、模块、JSON fetch、storage 正常 |
| 右工具窗口拖动边界 | 最大宽度扣除导航栏、可见会话栏及拖动间隙；会话栏关闭后才能继续向左扩展 | 实际 App 布局边界测量 |
| 活跃项目不回落 | 从空闲进入执行时把项目数组顺序提升并保存，渲染时不再用临时 busy 排序；完成/归档保持项目顺序 | 实际 Store 开始→结束→归档→保存→恢复测试 |
| 移动端产物不可查看 | 消息产物卡片与正文文件链接接入预览，授权消息范围内分块加密读取；支持 Web HTML、图片、PDF、文本、音视频，以及下载/系统分享 | 实际移动 Web + 桌面 dispatch + 加密 relay：多帧 HTML、样式、脚本、隔离存储、链接、下载 |
| 手机 HTML 本地依赖 | 电脑端在工作区边界内把 CSS、图片、JS 模块和静态 fetch 依赖嵌入可携带 HTML；限制文件数与展开大小 | 原生生产 `portableHTML` 验证 CSS、模块与 JSON 依赖嵌入；动态拼接资源、循环模块依赖等复杂站点需在电脑端查看 |
| 移动搜索跳动 | 页面推入完成后再请求焦点，退出先失焦；沿用稳定布局视口与保留页面方案 | Chromium 逐帧推入/推出、键盘视口变更、返回、横竖屏、减少动态效果；真实 WebKit 6 轮推入/返回共 81 帧验证通过；真实 iPhone 未接入 |
| 部署环境移出输入框 | 移除 composer 绑定选择器，保留部署插件内部绑定；会话菜单新增只读“查看部署环境” | 对话输入框无绑定入口，会话查看只发 context 请求，无绑定修改 |

## 自动检查

- `pnpm check`：通过架构依赖、原生接口契约与全工作区检查。
- `pnpm test`：通过。桌面 406 项，AgentPlay viewer 362 项；其他插件、服务端与共享包测试均无失败。服务端保留 1 项原有跳过测试。
- `cargo test --lib skills::tests`：3 项通过。
- `cargo test --lib host_preparation::tests`：9 项通过。
- `cargo test --lib html_preview::tests`：2 项通过。
- `scripts/verify-interaction-ui.mjs`：5 组实际组件交互通过。
- `scripts/verify-interaction-native.mjs`：原生 HTML 和网页镜像验收通过。
- `LUMO_LOCAL_RELAY=1 node scripts/verify-mobile-features.mjs`：加密连接、历史分页、工具收起、队列、产物、搜索等全流程通过。
- `scripts/verify-mobile-search.mjs`：搜索逐帧和横竖屏验收通过。
- `scripts/verify-mobile-search-native.mjs`：真实 WebKit 6 轮搜索推入/返回，81 帧的焦点、宽度与位移检查通过。

原生截图与结构化结果保存在 `work/interaction-fixes-20261116/`。测试只使用隔离的合成文件，未改写用户项目。

## 构建与发布

- Android 0.1.16 APK 已构建并暂存，29,139,609 字节；SHA-256 `b38783abc6e1d391843fdcc1cea1020d397e1034233f00bf4edb44ba600d4521`。
- macOS ARM、macOS Intel、Windows x64 0.1.36 均已构建，三平台源码摘要相同（`0e742cd713286ad042c7da7e95ca8a653803b0951d93d336456536d4b8590e24`）。
- `pnpm run client:update:verify` 通过：三平台文件字节、摘要、更新签名、签名版本、篡改拒绝；两个 macOS 应用 `codesign --verify --deep --strict` 通过。
- 包大小：macOS ARM ZIP 18,882,651 字节、macOS Intel ZIP 19,279,048 字节、Windows EXE 13,337,821 字节。完整结果：`work/interaction-fixes-20261116/release/release-result.json`。
- 官网、管理台与移动 Web 生产构建通过；服务器候选部署包已生成：`work/interaction-fixes-20261116/release/server-candidate.tar.gz`（4,283,742 字节）。
- 本地六个插件版本与源码一致：AgentPlay 0.1.4、部署空间 0.1.1、设计稿 0.3.4、知识空间 0.2.1、协作办公室 0.3.2、需求管理 0.2.1。本批未改动插件包，无需重复发布 npm。
- 用户恢复 SSH 认证后，官网、管理台、移动 Web 和 API 已部署到 `20261116T125458585Z`；API 容器健康，升级前数据库备份已保存。
- 客户端和 Android 下载包已上传；0.1.36 桌面更新已发布，三平台更新接口返回正确版本、URL 与签名。
- 公网移动 Web 搜索验收通过：20 帧入场、22 帧键盘视口检查，以及返回、横竖屏、列表滚动保留与减少动态效果检查；无页面运行异常。
- 公网下载及整站验收通过，共 68 项检查：四平台完整下载的字节/摘要、加密 relay、管理台、插件目录及 npm 包校验、官网各平台入口、移动 Web 渲染与浏览器无异常。结果记录于 `work/interaction-fixes-20261116/release/public-verification.json`。
- 本地覆盖安装须待当前运行的 Agent/团队任务结束；不会为升级中止用户执行中的任务。
