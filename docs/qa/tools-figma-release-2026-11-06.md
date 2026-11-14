# 工具面板、设计稿与 0.1.15 发布验收

验收日期：2026-11-06（北京时间）。服务器 release 标识使用 UTC。

## 已发布版本

- 桌面端 macOS ARM64、macOS x64、Windows x64：0.1.15。
- Android：0.1.10，应用包版本号 10；继续使用原有预览签名，未更换包名。
- 设计稿插件：`@lumo-app/figma@0.1.2`，已公开发布到 npm，后台插件市场已同步。安装包直接来自官方 npm registry。
- 官网、管理台、移动网页和 API：`/opt/lumo/releases/20261105T163856773Z`。部署前已备份数据库。
- 本机 `/Applications/Lumo.app` 已安装并实际运行 0.1.15，设计稿插件为 0.1.2，保留原有三个会话、令牌及插件数据。

## 实现与修复

- 工具入口显示为两列、左对齐的卡片；浅色模式白色卡片、深色模式跟随主题。点击卡片原位替换当前标签，其余标签及标签 ID 保留。
- 工具面板默认打开浏览器，开关显示选中态；关闭最后一个标签时收起整个面板。会话与面板相邻处移除圆角，调整宽度仅显示一条分隔线。
- 左侧项目标题占满行，点击标题展开或收起，保留独立的新建会话操作；新建项目不会修改当前会话的项目。
- Cursor 模型列表改用专用 CLI 目录命令；同账号跨项目复用缓存并合并并发请求。只有服务端明确要求认证时才执行认证，模型在启动命令中预选，避免重复 ACP 模型切换。
- 设计稿提供中文双栏界面、多个设计稿、搜索、令牌设置及明密文切换、画框预览、交互标注和按需 Agent 工具。左侧列表支持拖动、键盘调宽及宽度持久化，只保留右侧工具入口。
- Figma 原生请求按凭据隔离缓存，合并相同请求、限制并发，遵循 HTTP 429 的恢复时间；存在缓存时返回缓存，无缓存时显示明确的配额提示。强制同步不会绕过上游限流。
- 本机旧 UI 的原因是 Launch Services 启动了备份目录中的旧应用；已退出旧进程、明确启动已安装新版本，并注销备份应用、重新注册 `/Applications/Lumo.app`。安装脚本加入相同处理。
- 移动网页图标不再依赖 Expo 图标组件未捕获的异步生命周期异常。字体观察器超时后浏览器仍可继续下载并渲染，不阻断页面；原生平台仍使用原组件。
- 移动端正式构建注入 HTTPS API 域名；网页默认同源，原生默认 `https://lumo.org.cn`，修复旧 IP 回退导致的统计和更新访问问题。
- 部署检查隔离管理员初始化环境，避免测试数据库被发布凭据意外初始化；npm 元数据验证增加有限次数的网络重试。
- IP TLS 虚拟主机显式设置 `default_server`，解决无 SNI 的旧客户端被返回域名证书的问题。域名 SNI 仍返回域名证书。

## 验收证据

| 范围 | 结果 | 证据 |
| --- | --- | --- |
| 工作区类型与语法检查 | 通过 | `work/final-release-deploy-verified.log` |
| 工作区自动测试 | 537 通过，1 个 Redis 环境测试跳过，0 失败 | 同上；桌面 126、服务 24、设计稿 4、知识空间 2、AgentPlay 380、共享网页 1 |
| Rust | 93 通过，10 个外部环境/可选测试忽略，0 失败 | `work/final-release-rust-test.log` |
| 工具面板交互 | 浅色、深色、320px 窄面板、原位替换、最后标签关闭、选中态、单条分隔线、项目展开/新建通过 | `work/tools-join-close-validation.json` |
| 设计稿浏览器 | 令牌设置、双栏、画框画廊、标注、引用、调宽及持久化通过 | `work/figma-plugin-browser.json` |
| 设计稿原生集成 | 实际安装打包产物、macOS WebKit、宿主授权/存储、真实 MCP 子进程通过；设计 API 响应使用 fixture | `work/figma-plugin-native.json` |
| 真实本机安装 | 正确可执行文件、保留数据、默认浏览器、设计稿列表调宽、中文限流提示及冷却文件通过 | `work/local-tools-install-2026-11-06.json`、`work/deploy/screenshots/figma-installed-0.1.2.png` |
| npm / 插件市场 | 0.1.2 元数据、SHA-512、公开下载字节与本地已验收安装包完全一致 | `work/deploy/figma-public-release.json` |
| 移动端弱网 | 字体延迟 7.5 秒后正常显示，0 未处理异常；统计请求使用正式域名 | `work/deploy/mobile-font-fix.json` |
| 移动端功能回归 | 持久配对、导航、抽屉、目录/单文件选择、附件、失败消息编辑/重试、固定模式、执行折叠、图片预览、变更列表、会话管理、统计退出通过 | `work/mobile-0.1.10-features.log` |
| 桌面构建与更新签名 | 三平台大小、SHA-256、内嵌公钥、签名绑定版本与篡改拒绝通过 | `work/current-full-release.log`、`work/deploy/workbench-signature-result.json` |
| Android 构建 | APK 0.1.10 / versionCode 10、签名验证通过 | `work/android-0.1.10-build.log`、`work/android-0.1.10-signature.log` |
| 公网完整验收 | 健康、管理员登录与会话保持、匿名鉴权拒绝、npm 分发、二维码、加密 WebSocket 中继、网页渲染均通过；四种安装包完整下载大小与 SHA-256 一致，未跳过下载 | `work/deploy/verification.json` |
| 旧版更新接口 | 三平台 0.1.2 请求均发现签名 0.1.15 | `work/final-release-deploy-verified.log` |
| 原生更新下载 | 模拟 0.1.14 版本的真实 macOS WebKit / IPC，发现 0.1.15、下载校验进入 ready、丢弃后恢复 available；未在验收实例中执行覆盖安装 | `work/deploy/native-0.1.15-update-result.json` |
| 严格 TLS | 主域名、www 与 IP 的健康接口均通过证书验证；旧 IP 入口可取得 Android 0.1.10 更新清单 | `work/deploy/tls-final-check.json` |

## 明确保留的外部限制

当前真实 Figma API 返回 429，Retry-After 约五天。新版已真实验证冷却与中文提示，但无法解除账号/套餐的上游配额限制，因此不能宣称当前真实设计稿在线预览已经恢复。fixture 验收不代表突破该配额；此前成功的真实读取记录见 `work/nov5-live-provider-validation.json`。

Cursor 真实账号返回额度耗尽。模型目录从原 ACP 约 16 秒改为 CLI 实测约 1.8–6.9 秒；完整任务成功与端到端提速对比仍受账号额度限制，不能据此宣称任务执行速度验收通过。证据为 `work/cursor-acp-baseline.json`、`work/cursor-selected-model-startup.json`、`work/cursor-optimized-engine.json`。

macOS 构建使用 ad-hoc 代码签名，未进行 Apple 公证；Windows 未进行 Authenticode 签名，本轮未执行 Windows 实机运行或 Android 实机安装验收。Android APK 继续使用原预览签名。

域名 Let’s Encrypt 证书有效至 2027-02-02，IP 短期证书有效至 2026-11-11；`lumo-certbot.timer` 已启用。此前续期 staging 演练存在外部 DNS/CA 查询失败，本轮未重新执行或宣称该演练通过。当前公网证书严格校验通过。
