# 插件共享组件与 17 项反馈复验

日期：2026-12-12。范围：Git、Design、工作流的生产 bundle；共享样式同时构建到部署、知识空间、Requirements、Office、Team Console、AgentPlay。按 Apple Design 与 Impeccable audit / polish 做源码和实际渲染检查。这里是本轮反馈的增量验收，历史验收见 `plugin-ui-implementation-audit-2026-12-12.md`。

## 实施结果与组件约束

通用样式由 `packages/ui/plugin.css` 作为所有插件的最终组件层提供，`packages/plugin-build/index.mjs` 统一注入，AgentPlay 的独立构建也使用同一文件。局部插件 CSS 保留画布、分栏、文件列表等业务布局，删除冲突的通用输入聚焦规则。Git 的普通按钮、输入与多行输入已迁移到 `@lumo/ui`；选择器共用 `@lumo/ui/select`；Git、Design、部署的任务弹窗共用 `@lumo/ui/dialog`。确认框继承同一规范。

| 项目 | 统一规范 |
|---|---|
| 单行控件 | 32px 高，7px 圆角，12px 字号；组合搜索框内部输入 30px |
| 颜色 | 继承 `--soft` / `--text` / `--text-secondary`，浅深主题使用同一语义 |
| 聚焦 | 表单不新增外部 outline、黑框或光晕；普通按钮保留柔和内部键盘焦点提示 |
| 选择器 | 默认搜索名称、描述和分组；支持 ArrowDown、Enter、Escape 与无结果状态 |
| 弹窗 | 共享标题、关闭按钮、内边距、原生焦点约束、Escape 和焦点恢复；宽度可按内容任务调整 |
| 过渡 | 悬停 140ms、弹窗 180ms；代码检查确认尊重 reduced motion；刷新不触发布局动画 |
| 空态 | 插件使用各自业务 SVG；React 传 `image`，模板插件使用安全枚举 `icon` |

维护规范已写入 `packages/ui/README.md`。不将浏览器中的 Web 控件称为 AppKit 原生控件。

## 17 项逐项复验

| # | 反馈 | 结果与证据 |
|---|---|---|
| 1 | 输入框 outline | 公共层移除；发现并删除工作流 `#root` 与 Design 的旧高优先级 focus 规则。实际聚焦后的 computed outline 为 `none` |
| 2 | 按钮黑边 | 共用透明边框、柔和表面；有业务意义的画布选择轮廓保留 |
| 3 | Git 文件列表单行紧凑 | 行高 34px，仅显示文件名，完整路径保留在可访问名称与 title 中 |
| 4 | 暂存顺序与空组 | 已暂存在上；点击取消暂存全部后，已暂存 heading 数量为 0；窄布局同步撤下空暂存标签 |
| 5 | hover 两端间距 | 列表组内缩 8px、行内缩 5px，行操作位于选择表面内 |
| 6 | 差异信息累积与挤压 | 移除额外文件信息行，修复重复 sibling key，编辑器入口只在文件差异 header 右侧。连续选择四个文件均为入口 1、旧独立 header 0、差异区高 731px |
| 7 | 表单尺寸不一致 | Git、Design 与工作流实际采样均为单行 32px、圆角 7px。组合框内部输入 30px 属于同一外框的内部尺寸 |
| 8 | 选择框可搜索 | 分支、角色、Design 弹窗范围均实测连续逐字输入；空结果、方向键、Enter、Escape 可用。模型与 MCP 工具移除重复外置搜索框，名称/ID/说明由共同选择器搜索 |
| 9 | hover 白字白底 | 选项与选中分支使用明确文字和表面 token；深色高亮选项实际为 #eeeeee / #202020，约 14.04:1 |
| 10 | Git 刷新抖动 | 相同 context 不替换状态/刷新视图；后台读取保留现有内容。刷新前后差异容器 y=125、高=775 无变化 |
| 11 | Git 顶部简化与切分支 | 项目与分支相邻，移除分支前图标与重复元信息；常用同步操作保留，次要操作收进更多菜单。真实后端完成搜索 main→直接切换；菜单新建分支→创建并切换 |
| 12 | 分支与 tag 清理 | 真实后端 UI 完成独立验收分支与 annotated tag 删除；当前分支禁用删除，未合并分支由 `git branch -d` 拦截；tag 按精确对象 SHA 原子删除，拒绝零 SHA/错误 SHA/非法引用 |
| 13 | Design 两侧宽度拖拽 | 左侧 240→300、右侧 280→340 实测；右侧 Home→200、End→480；保持画布最小可用空间 |
| 14 | 大画布与所选区域导出 | 20,000×12,000 画框与整页 PNG 均成功落盘为 5,163×3,098，单独标题 PNG 为 1,000×192；右侧提供 PNG/SVG 所选区域导出。PNG 限制在 8192 单边、1600 万像素内并保持比例；SVG 保留矢量尺寸 |
| 15 | 底部可拖动工具栏与侧栏开关 | 工具栏位于画布底部，可拖动、方向键移动、Home 复位，位置随画布边界约束；两侧开关可收放，属性面板开关滚动后仍固定可见。修复窄布局展开按钮被画布 pointer capture 拦截的问题 |
| 16 | 插件上下文空态 | Design 画框/样式/组件，工作流流程图标，部署服务器，AgentPlay 活动图标，知识空间书籍/笔记/搜索；其余插件原有业务空态保留，不替换宿主全局形象 |
| 17 | 过渡动效 | 公共 hover、菜单、弹窗与局部面板采用短过渡；拖拽和高频数据刷新保持直接反馈；reduced motion 不添加位移或入场动画 |

所有破坏性 Git 验证均在 `work/qa/plugin-redesign-implementation-20261211/services/repo` 中进行。没有删除用户工作仓库的任何分支或 tag。

## Impeccable 最终人工审查

Implementation Integrity：在已观察范围通过。组件样式由一个公共层提供，业务布局保留产品差异；Git 的提交图使用连续父子线，Design 的装饰来自文档内容，操作浮层保持克制。检查到的本轮功能与样式回归均修复并复验，没有留下已确认的 P0/P1 UI 问题。

| 维度 | 分数 | 依据和边界 |
|---|---:|---|
| Accessibility | 3/4 | 键盘搜索、模态 Escape/焦点恢复、拖拽键盘替代已实测；不代表完整 VoiceOver/WCAG 认证 |
| Performance | 3/4 | 刷新布局稳定、图片分辨率受控、生产构建通过；未做大型仓库/画布 FPS 基准 |
| Theming | 3/4 | 浅深主题与菜单高亮已检查，删除局部控件漂移；未验证系统高对比度全部组合 |
| Responsive | 3/4 | 1280/800/390 观察；三主界面文档级 scrollWidth 不超过视口，Design 窄面板使用可收放侧栏和可横向滚动工具条；没有物理触屏证据 |
| Implementation Integrity | 3/4 | 共享组件、生产 bundle、真实 Git/Design 服务证据；原生 WebView 与 OS 文件对话框仍有验收限制 |
| **合计** | **15/20** | **Good；人工观察评分，不是自动 detector 认证** |

Impeccable launcher / detector 此前下载失败，按 skill 回退规则没有重试；使用源码、计算样式、实际操作和截图完成本轮审查。原生 macOS 控制连接此前持续超时，本轮使用生产 UI + 实际 Rust 服务验证。文件导出在 QA 传输层捕获 UI 生成的原始字节，不把它算作 OS 保存对话框已验收。浏览器导入仍受扩展文件 URL 权限限制，本轮未绕过该限制，也未重做被阻止的上传操作。真实远端发布/合并未作为本轮测试执行。

## 检查与证据

- 9 个插件构建通过：Git、工作流、Design、部署、知识空间、Requirements、Office、Team Console、AgentPlay；包括构建器资产上限检查。
- Desktop `tsc -b` 通过；Vitest **85 文件 / 531 测试通过**。
- Design Node **29**、Git Node **5**、构建器 Node **2**；知识插件在自身工作目录运行 **5** 项通过，包括空态图标与转义测试。知识编辑器测试依赖自己的 cwd，仓库根目录直接运行会解析错误入口，已经在正确目录复验。
- Rust `cargo test plugin_git:: -- --nocapture`：**23 通过、2 个交互夹具忽略、0 失败**。
- `git diff --check` 通过。
- 服务操作原始凭据：`work/qa/plugin-redesign-implementation-20261211/service-receipts.json`；导出字节在同目录 `exports/`。

截图来自实际生产 bundle。主界面使用可重复的验收数据，未写入产品源代码。

![Git 工作区](../../work/qa/plugin-redesign-implementation-20261211/controls-git-light.jpg)
![Git 连续提交图](../../work/qa/plugin-redesign-implementation-20261211/controls-git-graph.jpg)
![Design 画布与导出](../../work/qa/plugin-redesign-implementation-20261211/controls-design-light.jpg)
![工作流共享控件](../../work/qa/plugin-redesign-implementation-20261211/controls-workflow-light.jpg)
![共享弹窗](../../work/qa/plugin-redesign-implementation-20261211/controls-shared-dialog.jpg)
