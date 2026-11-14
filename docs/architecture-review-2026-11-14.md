# 2026-11-14 架构、实现与打包体积审查

> 后续追加的角色预设、部署信息隔离、本机安装及最新体积/测试结果见[本机更新记录](local-update-2026-11-14.md)。本文保留最初架构审查阶段的测量口径。

## 结论与范围

本轮完成了 5 个应用、共享包和 6 个插件的结构排查，并实际修改了插件宿主分层、权限校验、生命周期、共享构建、包审核、React 加载与订阅、数据库首次并发初始化，以及 Git 清理规则。现有整体方向适合继续采用「界面 / 应用服务 / 领域规则与契约 / 基础设施」的分层方式：状态与生命周期复杂的服务用类和注入端口管理，纯策略保留无副作用函数，React 负责视图与交互。

项目已有移动连接管理、仓库接口、原生执行引擎、共享编辑器和协议生成等基础。本轮在这些基础上修复有证据的问题，没有以文件数量或类数量判断设计质量。下面明确列出完成项、测量结果和仍需渐进拆分的大模块；本报告不等于所有架构债务已经消失。

初始 Git 状态为 `main` 分支、项目文件全部未跟踪，因此无法用常规已提交基线生成本轮 diff。审查前记录了文件 SHA-256、行数和大小，关键前端/构建文件保存了原文，并保存实际插件基线 TGZ；清单记录工作区观察值；原扫描未覆盖的 vendor 等文件可能原已存在但被旧规则忽略，不应把重新可见的文件都归为本轮新建，也不据此归因其他并行编辑。变更清单与证据位于 `work/architecture-review-2026-11-14/`。

## 依赖方向与职责

```mermaid
flowchart TD
  UI[React 页面与视图] --> Application[会话应用服务 / PluginDispatcher / 连接管理]
  UI --> SharedUI[共享 UI / 编辑器 / 设计令牌]
  Application --> Policy[领域策略与 protocol 契约]
  Application --> Ports[状态 / 持久化 / 原生调用端口]
  Ports --> Native[Tauri 命令适配与原生服务]
  Native --> Infra[SQLite / 文件 / CLI / 网络适配器]
  Plugin[独立插件] --> SDK[plugin-sdk / 共享 UI / 编辑器]
  Plugin --> Sandbox[沙箱消息协议]
  Sandbox --> Application
  Build[plugin-build / 服务端审核 / 原生加载器] --> Contract[protocol/plugin-contract.json]
```

| 层与入口 | 当前职责 | 边界原则 |
| --- | --- | --- |
| `apps/desktop/src/App.tsx`、`Conversation.tsx`、`PluginHost.tsx` | 页面编排、会话视图、沙箱挂载与消息运输 | 原生能力分发不再散布在宿主 React 组件里 |
| `lib/plugins/dispatcher.ts` | 插件调用应用服务，注入状态、存储同步、原生 IPC、事件和任务端口 | 不运行时导入 Zustand；每个沙箱实例独立管理生命周期 |
| `lib/plugins/runtime-policy.ts` | 后台任务读写分类、授权、项目范围检查 | 同一处定义运行时规则，界面无法越过原生端二次验证 |
| `lib/plugins/sandbox.ts` | iframe 内容、CSP 和启动脚本生成 | 沙箱构造与 React/能力路由分离 |
| `lib/plugin-surfaces.ts` | 按 manifest 解析侧栏/工具入口；兼容历史插件版本 | 历史插件 ID 特例集中，普通导航由贡献声明驱动 |
| `packages/protocol`、`plugin-sdk` | 跨端数据/传输声明、插件契约与调用类型 | 共享层不反向依赖应用或具体插件 |
| `packages/plugin-build` | 清单一致性、生产构建、CSS 压缩、资源大小和构建元数据 | 6 个插件共用默认构建约束，特殊流水线保留在插件内 |
| `apps/server/src/plugin-package.mjs` | 普通提交与官方发布共用的惰性归档校验 | 审核、所有权与发布事务仍由各自应用流程负责 |
| `apps/mobile` 的连接/仓库服务 | 单连接、多设备路由、凭据和普通元数据分层 | 维持已有可替换存储接口，不把通信生命周期放入页面 |
| Rust 领域服务及 `client_storage` | 最终权限、路径、数据隔离和持久化 | 插件只获得受限能力与自身命名空间，不获得 SQL 或数据库路径 |

`pnpm run check:architecture` 使用 TypeScript AST 检查工作区导入边界、未声明的命名工作区依赖和静态运行时依赖环；边界包含类型导入及跨应用资源引用，依赖环排除类型与动态导入。扫描结果为 **20 个工作区、359 个生产模块、0 个边界违规、0 个静态运行时依赖环**，违规或循环使检查失败。该检查覆盖字面量模块导入，不证明 Rust 语义、IPC 方法字符串、所有函数调用或运行时拼接依赖均无耦合，这些仍依赖人工审查与行为测试。

## 已修复的主要问题

| 优先级 / 问题 | 实际影响 | 修改与验证 |
| --- | --- | --- |
| P1：后台只读工具的写操作分类遗漏 `storage.delete` / `storage.batch` | 只读任务有机会调用修改存储的能力 | 写入、删除和批量修改统一要求可写任务授权；测试覆盖只读拒绝、授权撤销与项目范围 |
| P1：沙箱卸载后等待中的调用仍可能继续进入原生层 | 重载/卸载与异步保存交叠时，旧实例可能启动新的操作 | `PluginDispatcher.dispose()`、异步边界后的存活检查、任务 claim 匹配和停止后的轮询保护；测试覆盖保存期间销毁 |
| P1：新客户端数据库并发切换 WAL 时出现 `database is locked` | MCP 入队与插件轮询同时首次打开数据库，接纳任务失败 | 初始化阶段对 BUSY/LOCKED 做有界重试，仅重试幂等配置，不重放业务写入或迁移；8 轮、每轮 8 个并发首次写入检查数据完整性；原失败场景和原生全套回归通过 |
| P2：`PluginHost` 混合视图、策略、权限和能力实现 | 功能增长时组件难测试、难替换依赖 | 从约 751 行宿主中分出应用服务、策略和沙箱构造，React 宿主现为 311 行；422 行 dispatcher 独立接受注入依赖 |
| P2：普通提交和官方发布重复解析归档，权限/限额分散 | 两条分发路径容易产生接收与安装不一致 | 合并校验器；API 版本、18 个权限及资源限额来自同一 JSON，Rust 用 `include_str!` 读取同源声明；补重复路径、超限资源、未知权限和清单语义一致性测试 |
| P2：Office 包缺少 `package.json.lumo` 元数据 | 不能按其他官方插件相同的审核路径验证包内/外清单 | 补齐元数据，官方注册与测试矩阵覆盖全部 6 个插件 |
| P2：六个插件重复构建配置，源码与生成 HTML 混放 | 打包目标、压缩与大小限制容易漂移，生成文件容易入库 | 抽出 `@lumo/plugin-build`；Figma/知识面板源码迁到 `src/panel.html`；所有生成 JS/HTML 忽略，实际 TGZ 不带源码/测试/依赖目录 |
| P2：部分完全内联的插件仍声明运行时 npm 依赖 | 发布元数据误导依赖安装，Office 含多余 workspace 运行依赖 | Figma、知识、Office 的打包依赖归到 devDependencies，6 个实际包均无外部 runtime 依赖；插件离线执行方式保持一致 |
| P2：AgentPlay 字体路径按错误目录解析，生成 `src:none` | 看似包含字体规则，实际无法加载字体 | 正确相对 Vite `assets/` 解析并嵌入；缺失即构建失败；仅保留 Inter/JetBrains Mono Latin，其他文字使用系统字体；浏览器实际加载两种字体通过 |
| P2：桌面根组件静态引入低频页面和重工具 | 增大首屏 JS/CSS | 设置、引导、反馈、计划任务、宠物窗口、插件宿主及文件/来源/Forge 面板按需加载，统一 Suspense 边界与占位反馈 |
| P2：会话视图订阅全局状态且输入时重绑监听器 | 无关状态变更导致会话渲染，连续输入反复注册事件 | Conversation 从 App 分出并 memo；useShallow 精选配置/动作，只选择当前会话；模型/成员选择器收窄订阅；草稿 ref 支持稳定事件监听 |
| P2：官网下载页跨应用导入已有 public 图片 | 同一 PNG 在官网产物中出现两份 | 统一使用 `/mascot/lumo.png`，生产浏览器检查图片可解码，减少约 712 KiB |
| P3：编辑器测试目录和失效 UI 验收脚本积累 | 测试失败后残留目录；验收查找已经移除的 UI | 测试使用 after 清理 JSDOM 与临时目录；工作台检查当前团队状态；旧回放脚本委托真实 Office 插件验收 |

## React 规范落实

本轮按 `vercel-react-best-practices` 处理可验证的高价值问题：低频重组件动态导入、明确的 Suspense 反馈、会话与配置的细粒度订阅、隔离可 memo 的会话视图，以及只绑定一次、通过 ref 读取当前值的全局监听器。保留已有并发读取与状态持久化屏障，避免为了减小首屏破坏插件首次加载体验。

这里的 memo 和 useShallow 针对已经缩窄的依赖；没有把所有函数、对象和组件无差别加缓存。会话仍依赖的全局角色/配置变更会正常更新。入口按需加载降低首屏资源，所有功能仍会进入应用发布资源，因此不能据此宣称安装包同幅缩小。

## 体积实测

测量单位：下面客户端表为原始 **bytes**，插件汇总使用 **KiB = 1024 bytes**；MiB 为 1,048,576 bytes。首屏含 HTML 引用的 JS/CSS 及其静态依赖闭包，不含动态加载；gzip/Brotli 是传输估算，TGZ 与 ZIP 是实际生成文件。

前端基线使用审查前的源文件和原导入配置重建，桌面总资源与首屏字节均与初次记录精确一致；插件基线 TGZ 在修改前打包保存。桌面比较使用保留的浏览器构建目录，避免 Tauri 原有的重复 GLB 移除规则改变测量口径。`downloads/`、工具链、VM、缓存和历史分发包不计入客户端静态资源总量。

| 客户端 | 首屏 JS/CSS：前 → 后（bytes） | 首屏变化 | 全资源：前 → 后（bytes） | 总量变化 |
| --- | ---: | ---: | ---: | ---: |
| desktop | 1,814,922 → 1,690,727 | -6.84% | 12,725,504 → 12,732,774 | +0.06% |
| web | 288,363 → 288,363 | +0.00% | 6,557,990 → 5,829,169 | -11.11% |
| admin | 270,743 → 270,743 | +0.00% | 271,111 → 271,111 | +0.00% |
| mobile | 975,926 → 975,926 | +0.00% | 1,366,880 → 1,366,880 | +0.00% |

桌面首屏减少 **124,195 bytes（121.28 KiB，6.84%）**；gzip 从 **568,042** 降为 **533,638 bytes（减少 6.06%）**。桌面资源总量增加 7,270 bytes（0.06%），主要是拆分后的 chunk 包装及宿主修复代码；本轮收益是首屏和职责拆分。官网消除重复 PNG 后减少 **728,821 bytes（11.11%）**。Admin 和 Mobile Web 完成检查/构建，体积持平。

| 插件 | 当前 JS（bytes） | 当前面板（bytes） | JS+HTML：前 → 后（KiB） | 实际 TGZ：前 → 后（KiB） | TGZ 变化 |
| --- | ---: | ---: | ---: | ---: | ---: |
| agentplay | 1,153,202 | 182,552 | 1,194.21 → 1,304.45 | 394.68 → 480.21 | +21.67% |
| deploy | 322,691 | 18,565 | 336.24 → 333.26 | 117.11 → 116.47 | -0.55% |
| figma | 1,233,326 | 47,358 | 1,251.06 → 1,250.67 | 409.90 → 409.65 | -0.06% |
| knowledge-studio | 962,418 | 43,472 | 987.39 → 982.31 | 320.31 → 318.88 | -0.45% |
| office | 1,305,105 | 15,278 | 1,289.80 → 1,289.44 | 378.39 → 378.25 | -0.04% |
| requirements | 937,354 | 74,787 | 1,002.98 → 988.42 | 311.98 → 309.74 | -0.72% |

六个插件均低于宿主单资源 **2 MiB** 限额。通过 CSS 生产压缩和去除不必要元数据，五个插件的实际 TGZ 小幅下降，最大为 requirements（减少 2,290 bytes）。独立沙箱不能共享客户端的 React 运行实例；每个插件按离线单脚本交付，所以没有把这些依赖强行 external 到 CDN，也没有合并进客户端。

AgentPlay 实际 TGZ 增加 **87,575 bytes（21.67%）**：原包有 12 条失效字体规则，本轮正确包含两种字体，面板从 69,666 增至 182,552 bytes；入口 JS 字节保持不变。这是修复后的实际成本，不能把原有缺失字体当作有效的轻量基线。未保留不使用的其他字体子集。

### 原生应用与交付压缩包

本机重新运行生产 Tauri `.app` 构建，目标为 **macOS arm64**，完成后生成可复查 ZIP：

| 产物 | bytes | MiB |
| --- | ---: | ---: |
| release 原生可执行文件，签名前 | 38,429,968 | 36.65 |
| `.app/Contents/MacOS/lumo`，签名后 | 38,448,096 | 36.67 |
| `Lumo.app` 文件逻辑总量 | 39,087,426 | 37.28 |
| 本轮 `Lumo-macOS-review.zip` | 18,221,746 | 17.38 |

ZIP 路径：`work/architecture-review-2026-11-14/Lumo-macOS-review.zip`。这是本地构建，使用 ad hoc 签名、未公证，不是已经发布的更新包。应用体积包含已嵌入并压缩的前端，不能再把 dist 大小相加。`otool -L` 确认图形/WebKit 依赖系统 Framework。

保留已有 Rust `opt-level="s"`、thin LTO、单 codegen unit 和 symbols strip。可执行文件还包含本地推理、SQLite、PDF/文档解析、网络和执行服务，不能把这些能力简单移出离线客户端来换取数字下降。记录 `cargo tree --locked --offline -d` 与 Mach-O 段/动态库数据，后续可在同一源版本上用链接符号归因确定收益；当前存在间接引入的多个依赖版本，未强行升级或移除以破坏兼容性。

**原生前后归因限制：**审查开始时的本地 release 来自 2026-11-12，而工作区已包含更新内容；没有同源的原生基线。比较 JSON 中原生行是磁盘文件快照差值，不能解释成本轮修改造成的增减。其他 target 目录的 Windows/x64/macOS 产物及 Android 下载清单仅报告已有大小和时间，本轮未重建这些平台，也未测得它们的优化百分比。

## 文件清理与 Git 管理

清理 296 个可确认的临时文件/目录，逻辑大小 **2,534,276 bytes（2.42 MiB）**，包括 pytest 缓存、编辑器测试目录、过时日志/截图和根 `TRANSFER-MANIFEST.json`。删除明细保存于 `cleanup.json`。后续验证新生成的测量与浏览器证据统一写入忽略的 work 目录；这是有意保留的本轮审查资料。

`.gitignore` 现在按依赖/构建、插件产物、环境/应用数据、工具链/QA、编辑器/系统文件组织，覆盖 node_modules、dist、Cargo target、Tauri schema、tsbuildinfo、生成插件入口/面板、环境密钥、SQLite、运行状态、日志、临时文件和测试报告；`work/` 同时覆盖根目录与应用内的 QA 工作目录，防止 CLI 私有测试状态误入库。保留 `.env.example`、pnpm/Cargo 锁文件、源面板、原生 vendor 补丁、测试、文档和 `.agents` 配置；通过 check-ignore 验证。

Cargo 构建产物、虚拟机、工具链、备份和历史发布目录占据较大本地空间，但它们属于可复用构建/测试环境或历史交付物，已经忽略；本轮没有把它们误认为应用打包内容，也没有批量删除仍有用途的环境。重新构建插件后，生成文件不会重新进入待提交列表。

## 验证记录

| 检查 | 结果与边界 |
| --- | --- |
| `pnpm run check` | 原生传输契约生成一致性、工作区依赖检查、各包类型/语法/构建检查通过 |
| `pnpm run test` | **793 项通过、1 项跳过**；桌面 327、AgentPlay viewer 361、服务端 31，其余共享包与插件 74；Redis 多实例集成缺少配置而跳过 |
| `cargo test --lib` | **606 项通过、37 项忽略**；新增数据库首次并发场景及此前失败的工具回执场景通过。忽略项包含依赖真实环境的既有集成验收 |
| 全工作区生产构建 | Desktop/Web/Admin/Mobile Web、共享包与插件通过；最新桌面/官网分别重建，本机 Tauri 最终构建在前端验证之后执行 |
| Chromium 桌面启动 | 4 个场景通过：首次引导、未完成引导后的重启、显式重播、旧安装兼容 |
| Chromium 插件启动 | 6 个场景通过：保存去重、失败阻断、错误恢复、纯本地读取、需求/知识真实面板并行读取 |
| Chromium 工作台 | 文件/代码/diff、PDF/DOCX/PPTX/HTML、主题、审批、消息重试、当前团队状态、输入区、市场/更新入口通过 |
| Chromium Office 插件 | WebGL 场景、人物选择/运动、暂停、回放、主题与 375/550/1440 布局通过 |
| 实际插件 TGZ | 6 个均通过共享归档校验、manifest/metadata 一致、资源与当前构建字节一致、无源码/测试/node_modules 和 runtime npm 依赖；AgentPlay 另有精确文件列表/JS 语法验收 |
| 字体与官网图片 | 两种内嵌 WOFF2 实际加载；下载页复用的 PNG 实际解码通过 |
| 可复现依赖 | `pnpm install --offline --ignore-scripts --frozen-lockfile` 通过 |

WebKit 启动检查曾在本机无结果挂起并停止，不能标为通过；本轮交互验收依据为 Chromium。真实 macOS 原生编译成功并不等价于 WebKit 交互验收。编译仍报告既有 `fetch_update` 弃用提示，未直接替换为新 Rust 才支持的 API；不影响本轮构建与测试通过。

主要日志：`check-final.log`、`test-final.log`、`native-tests-final.log`、`build-final.log`、`desktop-build-final.log`、`web-build-final.log`、`native-release-build-final.log`、`workbench-ui.log`、`plugin-startup-chromium.log`、`office-plugin.log`、`deliverables-result.json`、`architecture-final.log`。这些文件位于本轮 work 证据目录。

## 仍应渐进处理的结构债务

| 优先级 | 位置与规模 | 后续边界与验收要求 |
| --- | --- | --- |
| P2 | Rust `lib.rs` 2,879 行、`host_team.rs` 2,196 行 | Tauri 命令薄适配按领域拆模块；团队调度状态机、事件/重试策略和执行适配分离。保留 generation、授权与持久化事务不变量，依靠现有回归逐步迁移 |
| P2 | 桌面 `store.ts` 1,660 行、`hub-runtime.ts` 1,608 行 | 继续将配置/资源管理、会话应用动作和运行事件协调分开；扩展已存在的注入端口，避免新领域服务重新导入全局 store |
| P2 | `Conversation.tsx` 830 行、其他组件的整库订阅 | 下一步抽出草稿/附件与待处理操作 hook；按实际渲染热点逐个收窄 selector，不为表面上的统一缓存所有对象 |
| P2 | 移动 `App.tsx` 1,928 行 | 导航编排与设备/设置/会话表单继续拆分，通信和凭据生命周期保持在既有服务内 |
| P2 | 共享文档编辑器 2,082 行、Figma studio 2,614 行 | 工具栏/编辑交互、序列化与画布控制器拆分；复用领域操作和共享 UI，维持离线/撤销/文件往返一致性 |
| P2 | `PluginDispatcher` 随能力增加可能继续增长 | 后续能力多时按有类型的 capability handler 注册，统一声明权限与请求 schema；当前 422 行集中路由仍比散落在多个 UI 入口易审查 |
| P3 | 桌面约 1.61 MiB 首屏，PDF/编辑器/3D 等较大异步块 | 后续按实际打开时延和使用率评估编辑器/预览拆包；不要把已经异步的解析器大小直接当成首屏成本。移动字体/原生依赖也需对应平台实际重建再决定 |
| P3 | 自动化覆盖范围 | 为实体 WebKit、Windows、Android 和配置 Redis 的多实例测试建立稳定执行环境；AST 依赖检查补充流程内 Rust/IPC 边界审查 |

这些项是已检查后保留的明确技术债务，不应被本轮的「0 个工作区越层导入」掩盖。文件较大本身不是故障，下一轮拆分应围绕独立变化的职责和可验证边界进行。

## 复现与查阅

```sh
pnpm run check
pnpm run test
pnpm run check:architecture
pnpm run build

# 独立包通过各插件的 prepack 构建；输出到忽略目录。
pnpm -r --filter './plugins/*' exec pnpm pack --pack-destination /absolute/path/to/packages
pnpm bundle:analyze current --packages=/absolute/path/to/packages
pnpm bundle:compare work/deploy/bundle-review-before.json work/deploy/bundle-current.json

node scripts/verify-desktop-startup.mjs
node scripts/verify-plugin-startup.mjs
node scripts/verify-workbench-ui.mjs
node scripts/verify-office-plugin.mjs

# 本机应用；本轮关闭更新签名产物生成以核验本地 .app。
pnpm run desktop:build --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

`pnpm bundle:analyze` 默认读取当前 dist；如果最后执行的是 Tauri 构建，桌面 GLB 按既有规则只保留原生压缩拷贝。本轮同口径对比命令使用 `--desktop=work/architecture-review-2026-11-14/after/desktop-browser`。原始前后 JSON 分别是 `work/deploy/bundle-review-before.json`、`work/deploy/bundle-review-after.json`，对比为 `work/architecture-review-2026-11-14/comparison.json`。正式源码目录中的本报告长期保留，work 下证据与产物不进入 Git。
