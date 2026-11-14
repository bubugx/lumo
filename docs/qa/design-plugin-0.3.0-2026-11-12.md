# Design 0.3.0：本机安装与交互验收

2026-11-12，本地测试客户端 Lumo 0.1.23 已安装至 `/Applications/Lumo.app` 并启动；Design 0.3.0 已通过客户端导入并启用。安装 ID 仍为 `lumo.figma`。本次最后安装的构建包含“先进入选择模式，再选择页面或节点”的修正。

## 最新交互修正

1. 点击编辑器右上角“交给 Agent”，进入选择模式，不要求预先选中图层，也不立即添加引用。
2. 悬停节点显示高亮，悬停画布空白显示页面高亮。点击节点引用该节点，点击空白引用整页；也可在左侧选择页面或图层。
3. 引用加入当前聊天草稿后退出选择模式。用户填写需求并发送后，Agent 才开始执行。无需选择“查看”或“编辑”。
4. Esc 或“取消选择”退出模式，不添加引用、不修改文档。普通选择与拖动继续用于编辑；原来的“先选节点，再交给 Agent”浮条已移除。

引用记录目标节点与当前版本。目标节点用于指明编辑焦点，实际写入授权仍覆盖该设计项目，不是节点级权限隔离。

## 本轮功能

- 启动默认进入管理台：搜索、打开、新建、导入、移除。移除多余的“项目管理台”标题，增强搜索框可见性。编辑器左下角返回管理台，编辑器不再创建项目。
- Design 保留右侧工具入口。工具面板可拖至占满会话区域，收起会话列表，拖回恢复。
- 左侧图层、中间画布、右侧检查器，操作工具在画布底部。统一紧凑输入、下拉、颜色与勾选控件，减少聚焦边框，图标提供悬停说明。
- 鼠标框选包含画框内空白区域，支持 Shift 多选；移动、尺寸、层级、对齐、分组、隐藏和锁定。
- 自动布局支持水平／垂直、换行、gap、独立四边 padding、fixed／fill／hug、尺寸约束、分布与对齐。
- 设计系统可直接新增、编辑、删除、从选中图层保存和应用样式；JSON 为可选导入入口。资源区提供形状、矢量、组件和图片预览，可直接插入。
- 钢笔通过点击与拖动生成锚点和贝塞尔控制点，支持闭合路径；已有矢量可编辑锚点和手柄。SVG 可导入为可编辑图层。
- Agent 通过本机工具直接创建、读取和修改设计文档，成功写入后画布同步，并显示构建动画。界面与 Agent 共享 SQLite、版本校验、原子批量修改及命令回执。
- 初始工具列表仅有 `tools_search`、`tools_load`、`tools_call`。完整 schema 按模块按需加载；实际调用再次校验插件状态、会话和资源授权。每连接最多 4 个模块／24 个工具，每次最多加载 8 项。
- 本机真实测试发现模型曾尝试创建 `SVG` 类型；工具参数已补充合法节点类型枚举和错误说明，SVG 路径应使用 `VECTOR`。

## 自动验证

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| Chrome + 真实 PluginHost、CSP、桥接及 Rust SQLite 测试进程 | 24 项通过 | `work/design-plugin-0.3.0-2026-11-12/browser-results.json` |
| Design 插件 Node 测试 | 20/20 | `work/design-picker-plugin-tests.log` |
| 桌面测试 | 353/353，45 文件 | `work/design-desktop-tests-0.3.0.log` |
| 原生插件工具授权、存储与回执 | 4/4 | `work/design-picker-native-tests.log` |
| 工具发现→创建→重载→编辑→读取→撤销授权链路 | 1/1 | `work/design-tools-tests-0.3.0.log` |
| TypeScript／原生契约检查与 macOS 打包 | 通过 | `work/design-picker-check-0.3.0.log`、`work/design-picker-client-build-0.1.23.log` |

最新 24 项浏览器检查包含：点击入口时不加引用；Esc 取消；真实 hover 高亮；随后点击 SVG 节点加入引用；页面空白引用整页；左侧列表选择；选择不写入、不自动启动 Agent；框选、版本冲突、Flex 几何、样式 CRUD、钢笔曲线、锚点、剪贴板、导入导出、亮暗主题、窄窗口及工具区全宽。

该脚本中的原生文件选择器和在线 Figma 服务为替身，不作为系统对话框或官方软件保真验收的证据。

## 本机真实 Agent 验证

使用已安装 Lumo 中的 Codex Agent（GPT-6.1-Sol）完成两轮实际任务，证据来自工具回执和 SQLite，不仅依据模型文字：

1. 从零创建“Design 0.3.0 本机验收”：390 × 844 画框、标题、两张任务卡片、星形 VECTOR 图标，共 24 个节点，保存并读回 v2。首次写入出现非法类型，模型修正后成功；随后补全工具 schema，使合法类型更明确。
2. 在本机点击“交给 Agent”，确认只进入选择模式；Esc 可取消。再次进入后直接点击画布标题，草稿加入 `targetNodeId: title` 的引用。发送只修改文案和填充色的需求，真实工具序列为 `tools_search → tools_load → design_document → design_edit → design_document`，五次调用均成功。
3. SQLite 项目变为 v3，`lastEdit.source` 为 `agent`，`nodeIds` 仅为 `title`。实际比较 v2/v3 的全部节点：只有 `title.text` 从“今天的计划”变为“今天，轻松完成”，以及 `title.fill` 从 `#20243B` 变为 `#5267DF`。画布和右侧检查器同步显示新值，未生成网页代替设计稿。

验收会话：`c657a412-585c-4aad-abd0-3115f2c496e3`，侧栏名称“本机 Design 0.3.0 验收：请使用客户端安”。项目 ID：`agent-c868669e703c5a60f6e8b84469216a17a5bacd5a434464d3f38f4e8e6e930142`。第二轮引用：`f2fb37bc-72cc-4a59-bd45-fa80dc0c9ff8`。

证据位于 `work/design-plugin-0.3.0-2026-11-12/`：`real-agent-tools.json`、`real-agent-document.json`、`real-agent-picker-tools.json`、`real-agent-picker-document.json`。安装二进制实际输出的工具类型声明另存于 `installed-tool-schema.json`。

## 安装核对与回退

- 安装后主程序 SHA-256：`5d7f219449705807e3d4d4c3ed6888213875c54e72d462f7ee67f885efef7839`。应用签名校验通过；本次为本地测试构建。
- 插件 `index.js` SHA-256：`d73228e14193b7d16ee608ff7463c6495cb311073fcf27228e073beb7afe4b06`。
- 插件 `panel.html` SHA-256：`e275b6b3ae91801dc047207b386c8682f6db733a7fc98c2bf056e30ac15087aa`。
- 已验证安装 release 文件、源码构建产物、最终包解压文件以及 workspace 中的脚本和面板缓存一致，插件为启用状态。
- 原三个项目版本仍为：Design 验收示例 v8、Design-native-roundtrip v5、Design-demo v3。
- 最终包：`work/design-plugin-0.3.0-2026-11-12/lumo-app-figma-0.3.0.tgz`。
- 安装摘要：同目录 `local-installation.json`。旧客户端、插件、workspace 和 SQLite 备份位于 `rollback/`，其中 `Lumo-before-picker.app` 为最后一次客户端更新前的备份。

## 能力边界

本版为轻量设计编辑器。高级路径布尔运算、完整约束、主组件同步和变体、多人实时协同及完整原型系统尚未提供。样式应用是一次性属性写入，未实现持续变量绑定。

Figma 专有剪贴板未解析，遇到时明确提示；可以从 Figma“复制为 SVG”后粘贴。`.fig`／`.sketch` 已通过真实字节生成及解析器往返检查，尚未在 Figma／Sketch 官方软件逐项验证保真。其他设计软件需导出已支持的格式，不承诺解析任意私有格式。

按需卸载工具可限制后续调用，无法抹去模型已读的历史上下文。构建动画表示宿主已确认的写入，不代表完整任务完成或设计保真。

本次 Design 验收不代表早期定时任务、持续目标终态和团队复核问题均已验收完成。定时任务“先保存本次触发、再启动 Agent”之间退出应用仍可能漏执行，不能承诺严格执行一次。
