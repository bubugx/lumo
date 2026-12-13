# Lumo 三个工具插件 UI 评审 · 2026-12-11

Method: dual-agent (A: assessment_a · B: assessment_b)

对象：当前工作副本中的 `plugins/workflow-studio`、`plugins/figma`、`plugins/git-workspace`。模式：Operate。交付为评审与改进建议，未修改产品实现。

整体结论：领域结构已经成立，低饱和度、细分隔线和紧凑控件适合 Lumo。最需要优化的是窄面板中的核心任务、持续可见的控制入口，以及错误发生后的解释与恢复。综合启发式评分 24/40，基础可用但存在明显交互缺口。21 项发现包含 5 项 P1、16 项 P2；没有发现 P0。F20 为源码确认的裁切风险，未实际复现裁切。

## 证据与边界

Assessment A 独立阅读当前源码并核对当前渲染截图，Assessment B 独立检查共享控件、CSS 和可访问性，不互相读取发现。根评审通过 CUA 在 Chrome 中操作当前源码编译的插件，检查 390、620、1050px 面板及浅深主题。内存 bridge 仅供应确定性样例，不代表真实 IPC、网络、文件对话框或大文档性能。已有用户编辑保持原样。

`impeccable context` 因引擎下载未完成而中止；随后读取现有项目文件。项目无 PRODUCT.md、DESIGN.md 或 critique ignore 文件。B 对三个 src 目录分别实际尝试 detect，显式指向预期引擎以避免再次下载，三次均 exit 127（引擎文件不可执行/不存在），因此不存在可报告的自动扫描计数，不能称扫描通过。macOS Tauri WKWebView 无 CDP；未注入检测覆盖层。未生成官方 Impeccable 快照/趋势，本文件是可直接阅读的评审存档。

预览文件和截图位于 `/Users/bubu/workspace/Lumo/work/plugin-ui-review-2026-12-11/`。临时服务器 PID 14218 已关闭，评审 Chrome 标签页已关闭。

## 设计判断

工作流的节点、入口与分支，Design 的图层与属性，Git 的文件与差异都有明确领域含义，值得保留。问题集中于状态和布局，不能靠增加装饰解决。

值得保留：工作流的撤销、键盘节点/连线与导航；Design 的本机自动保存、版本、原请求重试和最新版本恢复；Git 的批量暂存、差异视图、推送确认、分支草稿和容器查询。

| 启发式 | 分数 | 下一分对应改进 |
|---|---:|---|
| H1 系统状态可见性 | 2/4 | F3、F7：刷新失败和选中对象持续可见 |
| H2 用户语言与领域习惯 | 3/4 | F8、F10：工具发现和 Agent 入口 |
| H3 用户控制与自由 | 2/4 | F1：工具和返回路径常驻 |
| H4 一致性与标准 | 2/4 | F5、F9、F13：多选、手势、分支行为 |
| H5 错误预防 | 3/4 | F4、F5：冲突和修改作用范围 |
| H6 识别优于记忆 | 2/4 | F6、F8、F11：问题定位、工具列表、缩略图 |
| H7 灵活性与效率 | 3/4 | F12、F15、F16：提交、旧提交、键盘 Tabs |
| H8 清晰与简洁 | 2/4 | F2、F10、F12：容器与主任务 |
| H9 错误恢复 | 2/4 | F3、F4、F6：刷新、冲突、校验 |
| H10 帮助与说明 | 3/4 | F8、F14：工具和搜索范围 |
| 总计 | 24/40 | 基础可用，需要明显改进 |

## 优先处理

1. **F1 · P1：Design 工具栏会消失，并丢失恢复/返回入口。**唯一工具栏放在 `left && tab === layers` 内；收起图层栏时工具栏也卸载。≤740px 且左右栏均开时 CSS 隐藏左栏，画布工具和返回管理台一起消失。620px 默认状态、1050px 收起图层栏均已复现。把工具栏提升为独立常驻层，面板显隐与项目返回移到不会被隐藏的顶栏。资源、设计系统标签也不得影响全局工具。
2. **F2 · P1：工作流窄面板保留双栏，画布失去空间。**390px 中画布约180px，184px 节点被裁切，工具栏多行；620px 也只能看到单个节点。引入按容器宽度切换的工作模式：宽屏双栏、中宽属性抽屉、窄屏画布/配置/Agent 单视图切换。选中与返回路径要明确。
3. **F3 · P1：Git 刷新失败后静默保留旧数据。**`useRead` 同 identity 已有 value 时失败直接返回旧状态，用户无法知道 diff/分支/提交图过期。保留内容并标注刷新中、失败、更新时间与重试，避免把旧数据显示为最新。
4. **F4 · P1：Git 冲突阻断提交但缺少下一步。**冲突文件只通过 U 等状态呈现，任何冲突都会禁用提交；提交区域没有就近原因或恢复入口。把冲突独立分组，显示数量、提交禁用原因，并提供查看冲突文件/到编辑器解决。
5. **F17 · P1：Design 缺少可见键盘焦点。**共享样式强制抹除输入、下拉等 outline/shadow，Design 没有有效替代；画布也去掉 outline。已用 Tab 与计算样式核对输入焦点。为输入、组合控件、颜色触发器和画布补齐 focus-visible/focus-within，选中态与键盘焦点分别表达。

## 全部发现

| ID | P | H | 位置 | 问题 | 改进 |
|---|---|---|---|---|---|
| F1 | P1 | 3/6 | plugins/figma/src/studio.jsx:1550、1616；src/panel.html:1030 | 工具、显隐与返回路径被可隐藏图层栏控制，已复现 | 常驻工具层、顶栏返回与显隐、窄屏面板切换 |
| F2 | P1 | 7/8 | plugins/workflow-studio/src/style.css:577 | 窄面板双栏压缩画布，已复现 | 容器驱动的抽屉或单视图模式 |
| F3 | P1 | 1/9 | plugins/git-workspace/src/resources.jsx:19 | 刷新失败静默保留旧结果，源码确认 | 保留内容并显示过期、失败和重试 |
| F4 | P1 | 5/9 | plugins/git-workspace/src/worktree.jsx:19、186 | 冲突禁用提交但无就近解释和解决入口 | 冲突分组、说明原因、编辑器恢复入口 |
| F5 | P2 | 4/5 | plugins/figma/src/studio.jsx:467、1332、2163 | 显示选中 N 个，属性只更新第一项；多选面板状态已复现 | 多选摘要、混合值、批量更新，或明确单对象范围 |
| F6 | P2 | 6/9 | plugins/workflow-studio/src/studio.jsx:264、388 | 校验只报首错和计数，首错未请求居中 | 可点击问题列表、节点/端口定位、就近修复 |
| F7 | P2 | 1/4 | plugins/workflow-studio/src/studio.jsx:193、376 | Agent 面板时点击节点不显示普通选中状态 | 选中对象与面板模式解耦，持续高亮 |
| F8 | P2 | 2/6/10 | plugins/workflow-studio/src/inspector.jsx:156 | 工具节点要求手填精确 MCP 工具名 | 可搜索工具目录、说明、参数摘要；手填放高级入口 |
| F9 | P2 | 4/7 | plugins/workflow-studio/src/canvas.jsx:196 | 普通滚轮在工作流缩放、Design平移 | 统一普通滚轮平移、修饰键缩放及提示 |
| F10 | P2 | 2/6/8 | plugins/figma/src/studio.jsx:1423 | 三个 Agent 图标缺少可见语义，选择图标与画布编辑选择混淆 | 带文字的交给 Agent 入口，区分整份/当前选择/圈画 |
| F11 | P2 | 6/8 | plugins/figma/src/studio.jsx:1507 | 项目封面均为 Frame 图标，无作品缩略图 | 缓存首画板预览，保留标题和最近编辑时间 |
| F12 | P2 | 6/7/8 | plugins/git-workspace/src/worktree.jsx:64、237；src/workspace.css:170 | 窄屏提交折叠、多滚动；宽屏暂存列空白而文件/diff局促，截图确认 | 让差异占主区；窄屏双视图或固定提交操作条 |
| F13 | P2 | 4/5 | plugins/git-workspace/src/app.jsx:310；src/worktree.jsx:289 | 两个创建分支入口的起点/是否切换行为不同 | 共用创建分支弹窗，或明确仅创建/不切换 |
| F14 | P2 | 1/6/9 | plugins/git-workspace/src/Hosting.tsx:412、598 | PR 搜索只筛已加载分页，空态却暗示全库没有结果 | 服务端搜索，或标明范围并提供继续加载搜索 |
| F15 | P2 | 7 | plugins/git-workspace/src/resources.jsx:53 | 提交图只取最近160条，缺少继续加载和旧提交定位入口 | 分页与按SHA/说明搜索 |
| F16 | P2 | 4/7 | plugins/git-workspace/src/Hosting.tsx:843 | PR Tabs 缺少方向键、Home/End及单一Tab停靠点 | 使用 Tabs 原语或补齐ARIA键盘模型 |
| F17 | P1 | 3/4/7 | packages/ui/style.css:67；plugins/figma/src/panel.html:396、1501 | Design 表单和画布焦点不可见，源码及焦点样式核对 | focus-visible/focus-within，不全局抹除焦点 |
| F18 | P2 | 7 | packages/ui/style.css:2；plugins/git-workspace/src/patch.jsx:85、89 | Git diff继承user-select:none；浏览器计算样式已确认 | 正文恢复user-select:text，行号保持不可选 |
| F19 | P2 | 4/8 | plugins/figma/src/panel.html:3、1177、1565 | 活动标签用#6778ed小字，白底3.83:1、深底4.06:1 | 分离选框与选中文字色token，按主题达4.5:1 |
| F20 | P2 | 3/7 | plugins/figma/src/ui.jsx:51；src/panel.html:453、1516 | 颜色弹层放在滚动/裁切祖先内，无避让；源码风险，未复现裁切 | Portal/Popover、边界翻转、焦点进入/返回 |
| F21 | P2 | 9/10 | plugins/figma/src/studio.jsx:2458；src/ui.jsx:55 | 非法数字静默回退、非法HEX静默不提交 | 保留草稿，就近报错，aria-invalid与格式说明 |

## 认知负荷与典型用户

工作流在第一屏先展示 Agent、模型搜索、模型选择和刷新，核心节点指令靠后；窄屏负荷明显增加。默认应突出节点目标与指令，运行环境折叠成可展开摘要。Design 从可编辑画布进入找不到工具与返回路径的状态，是明显的体验低谷。Git 在刷新和冲突这类高风险时刻需要更明确的状态与下一步。

熟练开发者会被无法复制差异、旧提交定位和窄屏提交打断。首次使用者容易在 Design 无工具入口、MCP 手填工具名、Git 冲突禁用三个位置放弃。键盘/读屏用户需要焦点与Tabs键盘模型。Agent协作用户需要始终可见的选择范围和一致的交接入口。设计交付者需要可信的多选属性和项目缩略图。

## 建议实施顺序与验收

第一轮修复 F1/F2/F3/F4/F17，并把F5/F6纳入核心任务完整性检查。第二轮处理 F10/F12/F8 的入口与主任务布局，再处理其余效率和文案项。最后用 polish 做尺寸、间距、主题、对比度和状态统一。

三个插件采用同一组容器验收宽度390/620/1050px，但保留各自领域结构。关键验收包括：Design任意面板状态可找回工具和返回入口；多选编辑范围明确；工作流校验能定位所有错误；Git刷新失败/冲突有解释和恢复；diff可选择复制；键盘焦点可见。保存/网络/冲突的原生状态与性能另需真实客户端回归。

Questions skipped: read-only UI review; 本轮任务为审查与建议，没有进入实现决策。
