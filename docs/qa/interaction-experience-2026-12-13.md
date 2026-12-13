# 客户端与插件统一交互体验验收

日期：2026-12-13。范围：Lumo 桌面客户端、插件宿主、九个官方插件及共享 UI。延续现有主题、控件密度和直接切页规则。

## 参考分析与落地

参考用户提供的《LiteApp DevTools 交互流畅度与动效体验改造全景》。采用其中的空间因果、统一节奏、真实状态、合成层优先、隐藏暂停、系统与应用双路径减少动态，以及实际渲染验证原则。

统一规范位于根目录 [DESIGN.md](../../DESIGN.md)，组件使用方式补充在 [UI 使用说明](../../packages/ui/README.md)。以下规则由公共实现覆盖客户端和插件：

- `motion.less` 统一 120ms 操作反馈、180ms 入场、120ms 退出和减速曲线。菜单采用 Radix 根据触发器与碰撞结果计算的原点；普通操作按钮即时按压。弹层使用透明度和独立 scale，不覆盖拖动弹窗原有定位 transform。
- 页面切换直接显示目标内容。刷新、字段输入和列表数据到达不触发整页动画。
- 外观新增“动态效果”：跟随系统 / 减少动态效果。旧外观记录自动归一为跟随系统；偏好保存、跨窗口同步、已打开插件同步和插件初始文档使用同一策略。系统减少动态不能被应用覆盖。
- 主题初始文档和实时消息同时维护 `data-theme` 与 `.dark` 类，修复执行分析等 Tailwind 插件的浅深主题不同步与控件混用。
- CSS 同时响应系统媒体查询与 `data-motion="reduce"`。脚本共用 `isReducedMotion`、`canAnimate`、`subscribeMotion`；React 场景使用 `useMotion`。办公室、团队执行台和 Design 的视觉动画感知实时偏好与可见性；主动滚动、插件指南和客户端陪伴也响应偏好。
- 隐藏、hidden、inert 的 CSS 动画暂停，正在进行的颜色等过渡直接结束。插件接收 `surface.changed` 后同步根节点状态，任务通信继续工作。
- 办公室暂停时不创建空 GSAP 上下文，并使 ticker 休眠，避免清理过程中重新唤醒计时器；重新显示后按真实状态恢复。
- 刷新按钮随真实操作完成恢复，移除固定 560ms 等待。同步锁与 aria-disabled 阻止重复提交，同时保留 DOM、大小和键盘焦点。
- 客户端公共 Modal 记录并恢复实际触发位置，覆盖由外部状态打开、未使用 Radix Trigger 的弹窗。插件 Modal 与危险确认沿用原生焦点约束与 Escape；危险确认默认聚焦取消。
- 通知在悬停、键盘焦点、展开详情及文档后台时暂停剩余计时；替换、手动关闭和超量移除清理旧计时器。修正旧通知回调移除新通知容器的问题；通知位于当前最上层原生 dialog。
- 客户端分隔条把连续指针移动合并到下一帧，松手提交最后位置，卸载取消待执行帧，保留失焦清理和 Home / End / 方向键操作。

未引入新依赖。插件继续通过原有构建链携带公共规则。

## 实测结果

使用 Chrome、实际生产 React 组件、真实 `pluginDocument` 生成的 opaque-origin 沙箱及 MessageChannel。原生服务使用本地隔离数据；不执行真实部署、Git 写入或业务数据修改。

| 场景 | 结果 |
| --- | --- |
| 即时刷新按钮恢复 | 改造前五次平均 **563.04ms**；改造后五次平均 **10.80ms**，范围 6.9–12.8ms。测量的是点击到按钮恢复，不代表网络或后端请求加速 |
| 真实 pending 刷新 | 请求未结束保持忙碌；重复点击只产生一次请求；按钮尺寸、位置和焦点保持，Promise 完成后恢复 |
| 菜单与选择器 | 实际入场使用共用动画和 Radix 原点；选择、Escape、关闭后焦点恢复通过 |
| 客户端与插件弹窗 | 可输入、Escape 关闭、触发器焦点恢复；浅深主题截图通过 |
| 通知计时 | 300ms 测试通知在悬停或键盘焦点下超过 420ms 仍保留，离开后按剩余时间关闭；展开诊断持续可读 |
| 通知替换与限量 | 旧 dismiss 不移除新通知；最多四条；确认框内通知位于原生 dialog 内 |
| 分隔条高频输入 | 同一帧注入 80 次移动，帧内提交 0 次、松手提交 1 次，最终宽度正确；Home / End 正常 |
| 插件策略同步 | 初始文档、主题消息、隐藏恢复、应用偏好持久化、系统偏好即时变更通过；CSS 与脚本策略一致 |
| Design 运行中减少动态 | 使用实际 AgentConstruction 组件；启动节点更新的 Web Animations 后切换偏好，描边与节点入场动画均被取消，不重播旧更新 |
| 窄窗口 | 客户端验收页在 800px 下无页面横向溢出；九个插件均保留浅色、深色及 800px 截图 |
| 浏览器运行错误 | 所测客户端和九个插件未出现 pageerror |

基线与最终测量分别见 [baseline.json](../../work/qa/interaction-experience-20261213/baseline.json)、[results.json](../../work/qa/interaction-experience-20261213/results.json)。核心场景可重复运行：

```sh
node --experimental-strip-types scripts/verify-interaction-experience.mjs
```

九个插件使用实际 `panel.html` / `index.js` 构建产物。知识、需求、部署、工作流、Git、Design 采用隔离目录与设计稿；办公室与团队执行台采用三角色执行快照；执行分析采用空会话来源。减少动态时九个页面的运行中 CSS 动画均为 0。团队执行台正常状态保留与真实 active 任务对应的动态效果。

办公室与团队执行台另检查脚本帧回调：隐藏稳定后 250ms 采样为 0，重新显示后恢复请求帧；减少动态后无持续渲染循环，允许按需提交最终静态画面。此项是资源暂停与恢复验证，不作为原生硬件 FPS 基准。

## 工程检查

- 桌面全部 **89 个测试文件、546 项测试通过**。
- 办公室行为、路径、布局、回放等 **27 项测试通过**。
- `@lumo/ui`、桌面、Web、Admin、九个插件及 AgentPlay Viewer 类型检查通过。
- 桌面生产构建、九个插件生产构建通过；办公室 ticker 修正后单独重建并复验。
- 本轮修改的 TypeScript / TSX / 验收脚本 ESLint、Prettier 检查通过，`git diff --check` 通过。
- 保留既有大型编辑器、文档及 Viewer chunk 提醒，本轮没有增加拆包改造范围。

## 实际渲染截图

- [客户端浅色弹窗](../../work/qa/interaction-experience-20261213/client-dialog-light.png)、[深色弹窗](../../work/qa/interaction-experience-20261213/client-dialog-dark.png)、[800px 外观设置与交互](../../work/qa/interaction-experience-20261213/client-narrow.png)
- [知识空间](../../work/qa/interaction-experience-20261213/knowledge-studio-dark.png)、[需求空间](../../work/qa/interaction-experience-20261213/requirements-dark.png)、[部署空间](../../work/qa/interaction-experience-20261213/deploy-dark.png)
- [工作流](../../work/qa/interaction-experience-20261213/workflow-studio-dark.png)、[Git](../../work/qa/interaction-experience-20261213/git-workspace-dark.png)、[Design](../../work/qa/interaction-experience-20261213/figma-dark.png)
- [团队执行台](../../work/qa/interaction-experience-20261213/team-console-dark.png)、[协作办公室](../../work/qa/interaction-experience-20261213/office-dark.png)、[执行分析](../../work/qa/interaction-experience-20261213/agentplay-dark.png)

按 Impeccable 的 Operate 模式复核实际布局与交互状态，按 animate 的时长、减少动态和合成属性原则实现；办公室清理同时参考 GSAP performance / React 规范。共享视觉规则沿用项目现有设计。

本轮未重新打包安装完整 Tauri 客户端，未覆盖 Windows / Linux 原生 WebView、实体触屏或 VoiceOver。浏览器生产夹具、软件 WebGL 与静态检查结论限定于上述范围；未把参考文档中的性能百分比作为 Lumo 数据。
