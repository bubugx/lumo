# 三个插件实施后的 UI 审查

> 后续的 17 项反馈和公共组件规范已完成新一轮实施与复验，详见 [插件共享组件与反馈复验](plugin-controls-refinement-2026-12-12.md)。本文保留前一阶段的原始检查记录与当时的限制。

审查时间：2026-12-12。范围：Git 工作区、工作流、Design 生产插件，以及工作流工具目录的宿主接口。使用 Apple Design 和 Impeccable 的 audit / polish 流程，检查生产 bundle 的渲染、DOM、键盘操作和真实本地服务。

平台是 macOS / Tauri，采用 Operate 模式：清楚的对象、稳定的选择、明确的主操作、内容优先。390px 是桌面窄面板压力测试，不代表已经完成手机或触屏适配。

## Implementation Integrity Verdict

人工检查通过：三个插件使用一致的桌面工具体系，视觉结构服务实际内容。Git 使用真实提交父子关系绘制连续 DAG；选择分支是预览，切换是明确操作；工作流围绕画布和节点指令组织；Design 保留文档本身的外观，编辑控件随主题变化。提案中的样例数据没有写进产品代码，也没有承诺 Git 后台不支持的虚拟并行分支。

这不代表完整客户端验收通过。原生窗口控制连接持续超时，包括 Finder 对照调用。最新 QA App 已重新构建、启动，但原生 WebView 内的点击回归尚未完成。Impeccable launcher / detector 本会话此前下载失败，按其回退指示检查源码和渲染结果；没有自动 detector 的通过结果。Tauri macOS 的 WKWebView 也不提供该检测器需要的 CDP。

## Audit Health Score

这是已观察范围的人工评分，不是自动扫描分数或 WCAG 认证。

| 维度 | 分数 | 依据与限制 |
|---|---:|---|
| Accessibility | 3/4 | 命名、表单错误、模态焦点、PR Tabs、提交图键盘操作已检查；未完成 VoiceOver 和全部颜色组合认证 |
| Performance | 3/4 | 生产构建和资源上限通过；分页 80→160→181；缩略图按需生成、缓存；未做大型项目 FPS 基准 |
| Theming | 3/4 | 浅深主题已观察；明确 color-scheme，修复错误语义色；未宣称完整系统高对比度适配 |
| Responsive | 3/4 | 1280 / 620 / 390 主路径、800px 断点、宽→窄切换；未进行真实触摸测试 |
| Implementation Integrity | 3/4 | Git / Design 真实服务操作有落盘证据；原生宿主全流程和真实远端写入尚未验收 |
| **总分** | **15/20** | **Good，客户端最终验收仍待完成** |

最终观察范围中没有仍未修复的 P0 / P1 UI 问题。保留 1 项 P3 维护性问题；未验证项单独记录，不当作已确认的产品缺陷。

## 发现、修复与复验

| 严重度 | 问题与影响 | 修复与复验 |
|---|---|---|
| P1，已修复 | Design 宽窗口缩小时保留两侧面板，390px 发生遮挡；旧 480px 规则把图层抽屉压成 160px | `plugins/figma/src/studio.jsx:179`、`src/redesign.css:370`：ResizeObserver 在进入窄布局时收起两侧；800px、390px 面板互斥；图层 280px、属性 300px，页面无横向溢出 |
| P1，已修复 | Git 检查通过时，要求修改的 GitHub 评审没有阻止合并 | `plugins/git-workspace/src/review.js:19`、`src/Hosting.tsx:754`：按每位评审者的最新有效决定计算；普通评论不清除要求修改，批准/撤销可清除；分页未完整、读取失败也阻止合并；UI 显示原因并禁用合并 |
| P1，已修复 | completed 但没有 conclusion 的检查可能画成绿色 | `plugins/git-workspace/src/Hosting.tsx`：展示与判定共用 checkState；未知结论仍为 pending；Node 用例覆盖 |
| P1，已修复 | 工作流深色错误文字 #974928 对 #242424 仅 2.44:1 | `plugins/workflow-studio/src/redesign.css:23`：修复 editor-shell 内覆盖和 color-scheme；实际颜色变为 #f2a296，7.68:1；失败后保留输入并可重试 |
| P1，已修复 | 工作流校验定位触发 focus 后又自动打开配置，隐藏错误提示 | `plugins/workflow-studio/src/canvas.jsx`、`src/studio.jsx`：点击问题后保持画布，目标节点选中并居中，错误与问题列表仍可见 |
| P2，已修复 | Git 历史/PR 文件差异在窄面板被多列和过高元信息挤占 | `plugins/git-workspace/src/resources.jsx`、`src/redesign.css`：列表→详情→文件钻取；390px 返回入口可见，补丁独立横向滚动 |
| P2，已修复 | Design 非法输入静默回退，难以判断是否保存 | `plugins/figma/src/studio.jsx`、`src/ui.jsx`：非法数字/HEX 显示错误；数字 Escape 恢复旧值；颜色 Esc 关闭并恢复触发器焦点 |
| P2，已修复 | Design 图层展开按钮只有 13px 宽，基础文字偏小 | `plugins/figma/src/redesign.css:13`：展开目标至少 24×24，基础 13px，图层名称/属性 12px，已读取实际 DOM 尺寸 |
| P2，已修复 | Git 提交图缺少方向键快速移动 | `plugins/git-workspace/src/resources.jsx:107`：ArrowDown 焦点到第二行、Enter 更新详情、End 到最后一行，已实际操作验证 |
| P3，已修复 | 工作流执行设置使用 Unicode 展开图标 | `plugins/workflow-studio/src/inspector.jsx`：改为统一 Lucide ChevronDown，展开旋转 |

Apple 依据：`layout.md › Adaptability`：“Design a layout that adapts gracefully and consistently.”；`split-views.md › Desktop (macOS)`：“Provide multiple ways to reveal hidden panes.”；`focus-and-selection.md › Best practices`：“Avoid changing focus without people’s interaction.”；`color.md › Best practices`：“Make sure all your app’s colors work well in light, dark, and increased contrast contexts.” 这里将原则落实为 WebView 的容器布局、语义变量、HTML 焦点与显式控件，不把 Web 控件声称为 AppKit 原生组件。

## UI 覆盖

| 插件 | 已观察的界面与关键状态 |
|---|---|
| Git | 工作区/暂存/提交入口、文件差异；提交图/父提交/引用/分页；本地/远程/标签/Stash；新建分支、预览与显式切换；比较；PR 列表/概览/检查/讨论与评审/文件；Agent 历史/详情；空搜索、刷新失败/重试、禁用原因、模态初始焦点、PR Tab 方向键 |
| Workflow | 管理台、画布、节点配置/输出、执行设置、流程设置、共享知识库；MCP 目录读取/说明搜索/选择；Agent 编排/预设提示/模型选择/生成失败保留输入；问题列表与定位；窄面板返回路径、浅深主题 |
| Design | 管理台/真实缩略图、画布/工具条/图层/资源/设计系统；选择/多选共同属性/混合值；数字校验、颜色弹层；Agent 菜单、导出选项；返回管理台、侧栏抽屉、浅深主题、窗口缩放 |

DOM 采样未发现未命名的可见操作控件，采样页均无文档级横向溢出。原始小目标统计包含 Radix 隐藏原生 select、原生 checkbox 和缩放后的连线端口，不能直接作为 WCAG 失败数量。checkbox 的关联标签可点击，画布操作也可从配置/键盘到达。没有进行完整自动间距圆检测，不能据此宣称所有目标均达到 AA。

颜色取自 DOM/CSS，按 WCAG sRGB 公式计算，不从 JPEG 估计：

| 文本 / 背景 | 对比度 |
|---|---:|
| #272727 / #ffffff，主文字 | 14.94:1 |
| #666666 / #ffffff，次要文字 | 5.74:1 |
| #c8c8c8 / #202020，深色次要文字 | 9.74:1 |
| #2d64cc / #ffffff，蓝色 | 5.52:1 |
| #8bb8ff / #242424，深色蓝色 | 7.69:1 |
| #a23b32 / #ffffff，错误 | 6.55:1 |
| #f2a296 / #242424，深色错误 | 7.68:1 |

## 功能验证证据

- 桌面 TypeScript 通过；完整 Vitest 82 文件、525 测试通过。
- Git Node 5 测试、Design Node 28 测试通过；三插件生产构建及资产上限通过；git diff --check 通过。
- Rust Git 23 测试通过，Design 12 测试通过；子进程/交互入口按设计 ignored。新增真实服务 RPC fixture 编译成功。
- 最新 QA debug App 构建、启动成功，使用独立 identifier / 数据目录和本地插件路径，没有覆盖正式 App。
- 生产 UI + 真实 Rust Git 服务，在隔离仓库执行暂存→取消暂存→Stash 保存并切换 main→应用 Stash→暂存→真实提交→只创建分支→确认切换。SHA 为 `578ca5cd9aa5c9511b99a52ddb663ae4488a1e9e`；当前 `codex/ui-verified`，工作区干净，Stash 保留。
- 生产 UI + 真实 Design 服务：多选圆形/装饰卡片改宽 360，revision 1→2；撤销恢复 176/280，revision 3；重做恢复 360/360，revision 4；重新打开仍保留。
- Forge 失败检查/评审要求修改使用确定性场景，没有提交真实 PR、评论、评审或合并。
- 工作流 MCP 宿主测试覆盖资源范围、工具投影和会话/配置变化隔离；UI 已操作目录搜索与选择。未对真实 Agent 进行新生成/运行，错误恢复由明确测试场景触发。
- 补充导出验收：从生产 Design UI 依次点击 Figma、Sketch、Design、SVG、PNG、设计令牌六个选项，均实际完成编码并显示导出成功。QA 传输层将导出字节捕获到隔离的 `exports/` 目录，代替系统保存对话框；不作为原生保存对话框验收。检查归档 CRC、Figma canvas.fig 的 fig-kiwi 标识、Sketch 文档条目、SVG XML、PNG 1440×960 及 Design revision 4。PNG 已目视检查。再用生产解析器重新读取 UI 生成的 fig / sketch / design 文件，均保留 1 页面、10 节点、中文标题及两图层宽度 360。文件哈希与检查结果保存在 `exports/verification.json`、`exports/roundtrip-verification.json`。

原始证据：`work/qa/plugin-redesign-implementation-20261211/service-receipts.json`、`final-ui-dom-audit.json`、`git-native-services-verified.jpg`、`design-native-services-verified.jpg` 与 `*-final-*` 截图。HTTP 本地服务 bridge 不等于 Tauri IPC、权限门控或系统文件对话框。

## 剩余问题与边界

**[P3] 原有样式和新版覆盖样式并存。** 分类：Implementation Integrity / maintenance。位置：三插件原样式及 `src/redesign.css`。此次出现过旧规则优先级覆盖新版抽屉宽度，已用最终选择器修复。后续可按未使用选择器逐步清理，减少覆盖链；当前已观察操作不受影响。建议 `/impeccable polish`。

验证限制：原生 WebView 全流程、系统导入导出对话框、真实远端写入、真实 Agent 执行、VoiceOver、200% 文字缩放、系统高对比度和真实触摸手势尚未全部验证。最终“各项功能在客户端均正常”的目标未完成；连续三轮仍受同一原生控制通道问题阻碍，转为 blocked，等待外部条件恢复。

补充原生通道复查：QA 进程 PID 24458 仍在运行，原生应用清单也确认该实例存活；按显示名称读取界面仍在 35 秒后超时。导入 UI 已走到选择文件，上传工具因 ChatGPT 扩展未开启 Allow access to file URLs 而拒绝。浏览器安全策略又拒绝打开 chrome://extensions（只允许 http/https），未尝试绕过；已按工具要求移交浏览器，由用户决定是否临时开放该权限。此时没有把文件送入插件，解析器往返通过不能替代 UI 导入通过。

最终阻塞核对：QA PID 24458 仍存活；9 次 Git 写操作、6 次 UI 导出及 3 种格式的解析器往返记录均保留；最终截图与代码仍在，diff 空白检查通过。权限交接没有收到完成反馈，不能把自动目标续跑当成授权或控制归还。剩余原生操作依赖控制通道恢复，浏览器文件导入依赖用户决定本地文件权限。保留应用、验收服务和文件现场，不继续盲目重试或扩大权限。

## Positive Findings 与后续顺序

- 保留 Git 连续 DAG 与提交详情的联系；预览与工作区切换分离；合并阻塞理由贴近操作。
- 保留工作流宽窗口画布+配置、窄窗口单视图；先写指令，再展开执行细节；定位问题不改变所处视图。
- 保留 Design 常驻工具、可恢复侧栏、真实缩略图、混合值和版本/撤销反馈；主题不改变设计文档自身的配色。
- 原生控制通道恢复后，先补 `/impeccable audit` 的宿主路径，再执行 `/impeccable polish`。无需重新设计已验证布局。

报告已保存到仓库。Impeccable 检测引擎不可用，没有写入其内部审查存储，也没有声称有自动扫描通过记录。
