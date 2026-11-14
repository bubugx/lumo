# Lumo

Lumo 是一个基于 Tauri 2 的本地 Agent 工作台。你可以使用已有的 CLI 登录，也可以为会话或团队角色选择自己的模型配置。项目不要求先绑定工作区：空白会话会使用应用内的独立目录，之后可随时在输入框上方关联项目。

界面采用白色与浅灰色。左侧主导航提供会话、定时任务、工具配置和设置；只有会话页显示聊天列表，按关联项目分组，未关联项目的会话显示在“最近”。项目和列表均可折叠。会话侧栏与右侧工具面板可拖动、折叠。

## 大仓结构

```text
apps/desktop       React + Tauri 2 桌面工作台
apps/server        Node.js 22.13+ / Fastify 5 + SQLite：插件目录、审核、更新、设备中继、聚合统计
apps/web           官网、插件市场、发布者控制台、开发文档
apps/admin         管理后台：审核、官方标记、统计与审计
apps/mobile        Expo 54 + React Native：移动远程控制
packages/protocol  AES-GCM 加密与配对协议
packages/plugin-sdk 插件宿主 API 的类型与调用封装
packages/plugin-build 六个独立插件共用的构建、清单与资源限额校验
packages/web-shared 官网与后台共用的登录、请求和样式
plugins/knowledge-studio 独立发布的知识空间插件
```

桌面、移动端和公开插件目录无需登录。只有发布者控制台与管理后台需要账户。第三方插件包由发布者自行发布到公开 npm 仓库，平台保存版本元数据和审核结果。官方知识空间插件与客户端安装包可以由平台的同源 HTTPS 服务提供，并校验完整性；首版部署将这些文件和 SQLite 保存在同一台服务器。

架构、运行和边界分别见 [平台架构](docs/platform-architecture.md)、[部署说明](docs/platform-deployment.md)、[移动端选型](docs/mobile.md)。

本轮分层、插件机制、React 实现与客户端／插件包体积的排查结果见 [2026-11-14 架构审查](docs/architecture-review-2026-11-14.md)。`pnpm run check` 包含工作区依赖边界检查；`pnpm bundle:analyze <名称> --packages=<插件包目录>` 生成实际构建资源和插件压缩包统计，`pnpm bundle:compare <before.json> <after.json>` 对比两次结果。

当前机器的启动入口见 [本机开发环境](docs/local-development.md)。单机 Docker / Nginx 部署、跨平台构建、下载发布、HTTPS、备份与回滚见 [服务器维护说明](docs/server-operations.md)；完整发布流水线入口为 `pnpm run release`。

服务端业务全部使用 Node.js / JavaScript（ES Modules）实现，入口为 `apps/server/src/index.mjs`，不依赖 Python Web 服务。Python 用于 Blender 模型生成、安装包构建辅助、集成测试，以及部署维护中的 SQLite 备份和下载摘要校验；不参与客户端日常运行。迁移到其他机器、重新安装依赖与构建的步骤见 [项目迁移说明](docs/project-transfer.md)。

## 启动

开发环境需要 Node.js 22.13+、pnpm 10.33.0、Rust 稳定版，以及平台的 Tauri 2 开发依赖。macOS 需要 Xcode Command Line Tools。应用本身不包含 Agent CLI，需要另外安装并登录。

依赖管理统一使用 pnpm，工作区配置及增删依赖的方法见 [依赖管理说明](docs/dependency-management.md)。首次使用可通过 `corepack enable` 和 `corepack prepare pnpm@10.33.0 --activate` 准备固定版本；没有 Corepack 时可用 `npm install --global pnpm@10.33.0` 安装 pnpm。

```sh
pnpm install --frozen-lockfile
pnpm run desktop
```

仅预览前端：

```sh
pnpm run dev
```

浏览器预览不提供本机 CLI、PTY、文件写入、系统凭据和桌面宠物能力；请使用桌面版验证这些功能。

打包 macOS 应用：

```sh
pnpm run desktop:build --bundles app
```

产物位于 `apps/desktop/src-tauri/target/release/bundle/macos/Lumo.app`。构建脚本优先使用项目 `.tools` 中已有的 Rust，否则使用系统工具链。当前产物为本机开发构建，未做 Apple 公证。

生成带 Lumo 安装界面的 macOS DMG：`pnpm run installer:mac`。安装窗口保持简洁，仅包含品牌、原生应用 / 应用程序图标、箭头和一行提示。素材与布局、Windows 中文安装向导配置和重新生成方式见 [安装包设计与构建](docs/installers.md)。

macOS 首次打开被拦截时，先将 Lumo 放入「应用程序」并尝试打开一次，再进入「系统设置 → 隐私与安全性」，在安全性区域选择 Lumo 的「仍要打开」，按系统提示确认。官网下载页提供完整操作步骤。iOS 使用移动网页版，下载页可直接打开或扫码，并支持通过 Safari「添加到主屏幕」。

桌面端支持启动检查更新、签名下载、安装覆盖与自动重启；可在「设置 → 应用更新」手动检查。管理后台「客户端版本」可登记签名包并发布或下架版本。构建已启用更新产物生成，发行时需要提供仓库外的签名私钥；密钥准备、发布步骤与平台限制见 [客户端更新说明](docs/client-updates.md)。

## 使用

- **开屏引导**：首次打开会展示四步介绍，包含实时 3D 伙伴、漂浮卡片、工作台透视动画和团队连线动画。支持跳过、返回和步骤跳转，首次展示后即记录状态，关闭、跳过、重新启动和覆盖更新都不会再次自动展示；设置 → 通用 → 使用引导可以重新打开。引导兼容亮色 / 暗色主题，并响应系统“减少动态效果”偏好。
- **Agent 会话**：选择本机已安装的 Agent，直接发送任务；可添加文件、图片、Skill、文件引导和知识文档。
- **团队会话**：先在设置中创建角色，指定 Agent、模型、身份和头像；成员按钮处可直接选择团队成员。成员按职责自动拆分、执行、交接与复核，共享对话和实际产物；无固定讨论轮次。最多同时执行 3 项无冲突工作，同一角色和声明范围重叠的写入串行。`@角色` 可直接指派，成员也可继续派发后续工作。输入框上方可查看任务清单、暂停和继续，执行中发送补充会自动调整尚未开始的安排。
- **引用与命令**：`@` 可选择成员、项目文件或添加上下文。`/` 可发现内置命令、CLI 报告的命令和项目命令。项目命令支持 `.agents/commands` 与 `.claude/commands` 中的 Markdown 模板及 `$ARGUMENTS` / `$1` 占位符。
- **回复与过程**：用户消息在右侧，Agent 回复在左侧；团队回复显示角色头像。执行中显示紧凑记录，完成后自动收起，保留操作数和耗时。展开单条记录查看命令、输出及退出码，长输出限制在详情区内滚动。
- **右侧工具**：Git 变更、PTY 终端、浏览器与文件。收起面板时，Agent 的工具活动可通过浮窗查看，并可一键展开工具。
- **办公文件与电脑应用**：单 Agent 和团队角色均可按需发现办公工具，创建并预览 DOCX、PPTX、XLSX。macOS 支持读取应用界面、点击、填写文字、快捷键与截图；首次使用需在系统设置中为 Lumo 开启辅助功能和屏幕录制，操作仍遵循会话审批。详见[使用指南](docs/user-guide.md)。
- **浏览器**：支持前进、后退、刷新、系统浏览器打开和页面节点选择。省略协议的域名补全 HTTPS，本地开发地址默认 HTTP。选中的节点会变成可发送的文本附件，包含网页地址、选择器和文本片段。
- **审批与问答**：会话可选择逐次确认、自动审批、完全访问。CLI 提供的授权请求与用户问题会显示为交互卡片；多问题表单会逐项收集答案。不同 CLI 的原生沙箱能力不同。
- **定时任务**：支持单次、每天、工作日和间隔执行。任务自动运行，无需单独配置审批模式。执行记录可以返回对应会话。

## Agent 与模型

内置目录包含 Codex、Claude Code、Cursor、CodeBuddy、DeepSeek Harness、ZCode、OpenCode、OpenClaude、Pi（通过 pi-acp）、oh-my-pi、Hermes、Cline、Kimi、Qwen、Gemini。选择器只显示本机检测到的 CLI；设置中可以查看支持目录并调整命令、参数和协议。

适配层包括 Codex app-server、Claude stream-json、ACP 和 ZCode Protocol v1。检测到可执行文件不等于已经登录，也不保证其当前版本符合协议。请按 CLI 的官方方式完成安装与登录。

Codex 与 Claude 子进程使用 Lumo 应用目录中的独立状态目录，仅首次复制现有认证与基础配置，不复制 CLI 会话历史。Codex 的 SQLite 和日志目录也显式隔离，Lumo 新建的会话不会写入默认 Codex 客户端历史。旧版本已产生的外部历史保留；迁移后 Lumo 保留消息并建立独立原生会话。ACP / ZCode 暂无统一会话目录隔离能力。

Agent 配置支持上传 PNG、JPEG、WebP 或 GIF 图片作为头像（最大 5 MB，自动居中裁剪），也可以选择内置头像。保存后在 Agent 列表与回复消息中显示，团队角色仍可设置自己的独立头像。

选择“原生模型”时保留 CLI 自身登录与配置。添加自定义模型只需名称、Base URL、模型 ID 和 API Key，默认自动识别供应商接口；高级设置中仍可指定接口以兼容特殊网关。会话、团队角色和定时任务共用全部自定义模型，不再按 Agent 协议过滤。

Lumo 为每个自定义模型任务启动带临时令牌的本地适配服务，在 OpenAI Responses、Chat Completions 和 Anthropic Messages 之间转换文本、图片、函数工具、工具结果、流式输出和用量。Codex 自定义工具的输入和命名空间也会转换；原生接口匹配时保留供应商字段。真实密钥由后端持有，CLI 仅得到本机地址与临时令牌，任务结束时服务和上游请求一起关闭。自动识别只在接口不存在时尝试其他接口，不会在鉴权失败、限流或模型不存在后继续重试。应用不修改用户的全局 CLI 文件。

模型设置的“测试推理”会发送一次小型实际推理请求，最多生成 16 个 token。供应商仍需支持该模型的图片和工具调用能力；加密推理状态不会跨协议传递，供应商托管的搜索工具和服务器侧历史引用无法转换时会明确报错。ACP / ZCode 还需要对应 CLI 支持环境变量或协议中的模型覆盖。

本机实际账号验收使用 Codex `0.162.0-alpha.17.2`。真实 Codex 与 Claude Code `2.1.314` 均通过同一个本地 Chat Completions 测试模型完成“调用终端工具 → 回传结果 → 最终答复”；此项验证真实 CLI 和本地协议适配，不代表 Claude 供应商账号或所有第三方网关的实测。ACP / ZCode 通过真实子进程管道的协议夹具验证。

## 资源与插件

工具配置采用左分类、右配置的布局，集中管理 MCP、Skills、规则、知识库与插件。全局资源用于所有会话，项目资源跟随会话关联的项目。独立“资源映射”入口已移除；旧映射文本兼容为规则，保留原文件。

首次引导的最后一步，以及设置 / 工具配置中的“从 Agent 导入”，可以选择已安装的 Agent，预览并勾选其 MCP、Skills、AGENTS.md / CLAUDE.md 等工作指引与规则。默认读取常见配置目录，也可手动选择目录或项目。支持标准 JSON / TOML 配置，完整复制 Skill 的脚本与参考文件，不修改源目录；按来源去重，停用资源默认不选，手动导入后仍保留停用状态。部分 Agent 的 JSONC / JSON5 或专用配置格式尚未适配。

MCP 添加与编辑在一个弹窗表单中完成，包括服务名称、传输类型、命令与逐项参数、环境变量或 HTTP 地址与请求头。可选高级 JSON 编辑器提供语法高亮、行号、校验与格式化；切换编辑方式会保留已有配置。HTTP 服务要求授权时会尝试 OAuth 元数据发现、动态客户端注册、PKCE、回调校验和令牌刷新；也可以提供服务所需的 clientId。需要供应商支持相应 OAuth 流程。

Skills、规则和知识库在一个表单中完成配置。Skill 使用一个“导入”按钮；macOS 的同一个原生选择器支持多选 Markdown、ZIP / `.skill` 包以及含 `SKILL.md` 的文件夹，一次最多 30 项。导入时自动读取名称与说明，并保留包内的参考资料和脚本；部分失败时保留成功项并显示具体原因。其他平台的文件选择器支持多选文件和包。规则可导入 Markdown / 文本文件。导入的 Skill 包需包含且仅包含一个 `SKILL.md`，不支持符号链接。

知识库支持多个文档、整个文档目录、网页站点和手动内容，可混合为一个知识库。支持 Markdown / MDX、TXT、RST、AsciiDoc、CSV、JSON、HTML、含文本的 PDF 和 DOCX。保存时解析文档并切分片段，使用 SQLite FTS5 / BM25 全文检索与本地 Embedding 语义检索融合排序；页面内可准备模型、试搜、查看来源、编辑来源与更新索引。源文档保持原样，旧版 Markdown 知识库也可使用。

语义模型采用 MIT 许可的 `intfloat/multilingual-e5-small`，由开源 Candle / Tokenizers 在本机 CPU 推理，384 维、L2 归一化，按 RRF 融合两路候选。首次在知识库中点击「准备模型」下载约 465 MiB 固定版本权重，校验 SHA-256 后缓存；之后解析、向量计算和查询可离线运行。未准备模型或推理失败时回退全文检索并显示状态。模型准备后会补建已有知识库的索引，刷新时按模型版本与文本指纹复用未变片段。较长片段按 token 窗口编码，避免尾部内容被截断。详细实现与运行说明见 [知识库检索](docs/knowledge-retrieval.md)。

Agent 通过内置只读 MCP 工具 `knowledge_search` 与 `knowledge_read` 按需查询当前会话可用的知识库，初始上下文只包含库名和检索说明，不包含全文。检索支持中文和英文关键词，以全文和语义融合结果排序，每次最多返回 8 个片段；需要上下文时可读取相邻片段。Embedding 在本机运行，无需配置远程向量服务。文件引导和 Skill 仍按原有方式传给任务。

网站导入仅抓取同站点、同目录内的公开文档链接，默认最多 20 页，可设为 1–100 页。扫描 PDF 需要先 OCR，需登录或依赖 JavaScript 的网页建议导出后导入。每库最多 500 份文档、50 MiB 解析文本，单个文档最多 20 MiB；源内容变化后手动更新索引。部分来源解析失败时展示提示，全部解析失败则保留已有索引。

完整示例是 `plugins/knowledge-studio` 的「知识空间」：知识集合、文件 / 目录 / 站点 / 文本导入、混合检索、来源引用、研究笔记和交给 Agent 草稿。插件作为独立 npm 包构建，不内置在桌面安装包中；保留 `examples/plugins/focus-panel` 作为最小 API 示例。从工具配置 → 插件导入目录，查看并启用后打开面板。插件可以通过 `contributes.sidebar` 注册左侧导航入口，通过 `contributes.tool` 注册会话右侧工具页签；两者共用插件的 sandbox 面板和权限校验。插件 API 与权限见 [插件开发说明](docs/plugin-api.md)，也可在「工具配置 → 插件 → 开发文档」离线打开，包含目录、代码复制、完整示例、API、主题适配、打包、调试与发布说明。插件界面通过左右两种入口展示；无入口的纯逻辑插件在启用后后台运行。配置弹窗可拖动标题栏调整位置。

## 桌面伙伴

Lumo 是原创的圆润小巫师形象，在独立透明窗口中显示。提供呼吸、眨眼、挥手、魔法棒施法、等待确认和完成反馈等状态动画。拖动移动，双击返回主窗口；有进行中或待确认任务时显示短进度条，悬停后切换成任务数按钮。点击展开任务列表，再点击任务打开对应会话。任务列表只显示进行中的任务，没有任务时隐藏。点击列表外或按 Escape 收起。

思考状态使用抬眼、不同高低的眉形、短嘴线与左上方问号 / 思考光点，手臂保持自然弯曲。授权状态使用请求式抬手和 O 形嘴；执行状态包含身体前倾、手臂交替和脚下移动光点。系统减少动态效果时保留静态状态表情。

形象大小可以拖动右下角缩放按钮或使用大小面板调整，范围为 160–320 逻辑像素，默认 220。拖动期间保持渲染画布尺寸，避免反复重建画布造成闪动，大小保存在本机。模型源文件是 `apps/desktop/assets/lumo.blend`，运行资产为 `apps/desktop/public/mascot/lumo.glb`，静态图为透明背景 PNG。

重新生成模型需要 Blender：

```sh
pnpm run mascot
```

## 数据与调度边界

正式版的本机数据统一存放在 `~/.lumo`。MCP 配置位于 `mcp/`，Skills 完整包位于 `skills/`，AGENTS.md 等工作指引与共享规则位于 `rules/`，知识库来源清单和检索索引位于 `knowledge/`，插件快照位于 `plugins/`，本地语义模型位于 `models/embeddings/`。会话、角色和调度元数据位于 `workspace.json`，附件位于 `attachments/`，未关联项目的会话使用 `chats/` 子目录。设置 → 通用可以查看和复制资源目录。

首次启动新版时，从原系统应用数据目录复制已有数据、迁移资源引用并保留旧目录；同名但内容不同的资源不会被静默覆盖。项目内 `.lumo/`、AGENTS.md 等仍由各项目自行管理。QA / Verify 分别使用 `~/.lumo/instances/<应用标识>/`，与正式版隔离。API Key、OAuth 令牌与移动配对信息保存在当前实例的 `credentials/` 下；Unix 目录权限 0700、文件权限 0600，原子写入，不再访问系统钥匙串。旧钥匙串中的值不会自动读取，旧模型密钥需重新保存、MCP OAuth 需重新授权；首次引导记录保存在应用数据目录的 `onboarding-seen` 文件中，与版本及 WebView 缓存无关；旧版已完成引导或已有工作区的用户升级时自动继承。主题和插件偏好等 WebView 设置使用对应应用的本地存储。

定时任务依赖 Lumo 进程运行。关闭主窗口会隐藏窗口并保持调度；Cmd+Q 会退出。退出或休眠期间不执行任务，恢复后对错过的周期补跑一次；同一任务不会重叠启动。当前没有系统守护进程或云端调度器。

## 验证

```sh
pnpm test
pnpm run check
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
```

本轮大仓、插件、官网、后台、移动联动与待办见 [平台验收](docs/platform-acceptance.md)，此前桌面能力的证据见 [历史验收记录](docs/acceptance.md)。

默认自动测试不调用真实供应商。真实 CLI 验收为显式执行的 ignored 测试：模型适配测试需要 `LUMO_REAL_CODEX` 或 `LUMO_REAL_CLAUDE`；知识库端到端测试还需要 `LUMO_NATIVE_CODEX_HOME`（已有登录的配置目录）和 `LUMO_KNOWLEDGE_BINARY`（release Lumo 可执行文件）。知识库夹具位于 `apps/desktop/src-tauri/tests/fixtures/knowledge`，通过真实 Codex 查询本地合成文档，不访问用户项目；原生会话与认证副本写入项目 `work/` 中的独立目录。

## 实现参考

Agent 接入、模型配置和工作台交互参考了以下项目的设计，Lumo 使用独立的 Tauri / Rust 实现与原创模型：

- liteapp-simulator-electron：`feature/ai`，参考提交 `83c919d02cdf3c4448df1cbe43a1bb359e7a602b`
- [stablyai/orca](https://github.com/stablyai/orca)：`8cc687818e59e455d355281c9c1acbf05e9c3de8`
- [farion1231/cc-switch](https://github.com/farion1231/cc-switch)：`ddcb111765be66ed9e7e43e240497fd2c9576688`

空白会话提供可自定义的快速开始提示词，点击只填入草稿。可以新增、编辑、排序、删除或恢复默认，并保存到当前应用实例。开屏引导铺满主窗口，在通用设置可重新查看。设置和工具配置中的「从 Agent 导入」直接在内容区打开，按 MCP、Skills、规则、AGENTS.md 四个 Tab 展示扫描结果，分类显示数量、空态和独立全选；切换保留选择；支持内置 `.system` Skills、相对配置路径和项目中的 Agent 目录。

## 平台开发

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run dev:server  # 4545
pnpm run dev:web     # 1430
pnpm run dev:admin   # 1431
pnpm run dev:mobile  # Expo Web 8081
# 也可 pnpm run dev:all 同时启动上述四个开发服务
pnpm run desktop    # 单独启动真实桌面应用
```

管理员仅在配置 `LUMO_ADMIN_EMAIL` 和至少 12 位的 `LUMO_ADMIN_PASSWORD` 后首次创建，仓库没有默认生产管理员。官网 / 后台共用服务端 HttpOnly Cookie 会话。上线必须部署 HTTPS / WSS，开发阶段只允许回环地址使用 HTTP。

```sh
pnpm run check
pnpm test
pnpm run build
pnpm run plugin:pack
# 配置 JDK 17 / Android SDK 后生成 ARM64 开发签名预览 APK
pnpm run mobile:android
```

`pnpm run build` 构建各前端的 Web 资源；桌面原生应用用 `desktop:build`，Android 预览 APK 用 `mobile:android`。Android release 构建与 ARM64 模拟器交互已通过，工具链和验收范围见 [移动端说明](docs/mobile.md)。当前 iOS 交付使用移动 Web，无需编译 IPA；可选的原生编译仍需完整 Xcode，商店发布还需正式签名与物理设备验证。`expo export --platform all` 只检查 Web / iOS / Android JavaScript 与 Hermes 包，不生成可安装的 IPA / APK。

市场版本需要管理员审核后才公开；桌面先展示权限，再下载、SHA-512 校验和安全解包，安装后默认关闭。更新由用户检查并确认，不静默启用。完整发布流程和同一份宿主文档见 [插件开发说明](docs/plugin-api.md)。

移动端在「设备」页扫描电脑端生成的连接二维码，识别后自动连接，无需输入配对信息或注册账号。每次连接需桌面确认，服务仅转发端到端加密的消息；可查看任务、上传文件和图片、创建无项目会话、切换任务／群聊与成员、继续对话、停止任务和回答审批；会话列表支持搜索、置顶、重命名、归档、恢复和删除。附件与会话管理需电脑端和移动端同时升级至 0.1.1。解除配对立即撤销中继令牌。桌面配对信息保存在应用资源目录的 `credentials/`，原生移动端使用 SecureStore；Web 版为开发预览，配对保存在浏览器本地存储，请勿在共享浏览器使用。

## 问题反馈与体积分析

客户端左下方「问题反馈」支持选择诊断日志时间范围、问题描述和截图提交，管理中心「问题反馈」提供日志/图片查看与处理记录。详见[问题反馈](docs/feedback.md)。当前桌面生产包和本地语义模型缓存的测量见[客户端体积分析](docs/client-size-analysis.md)。
