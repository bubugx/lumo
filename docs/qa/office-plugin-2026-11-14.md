# 协作办公室插件开发与本机验收

日期：2026-11-14。

## 拆分分析

原实现的 `TeamWorkbench` 在客户端直接组合角色关系图、回放控制、角色执行详情和任务控制。`team-replay` 混合了宿主的事件记录和展示端的历史还原，`Tools` 的固定 `team` 类型与 `TeamProgress` 的可视化入口让用户即使没有安装插件也始终携带该功能。

本次将边界调整为：客户端负责实际协作执行、状态和事件记录；插件负责办公室场景、动画、角色选择、执行详情与回放。宿主的 `team-events.ts` 继续记录状态、角色、阶段、标题、前置依赖和交接变化。`plugin-collaboration.ts` 生成当前群聊的只读投影；`PluginHost` 通过 `collaboration.snapshot` 和 `collaboration.changed` 提供快照与变化通知，重新检查插件启用状态和当前权限。未选会话或单人会话返回 null。

客户端已移除 `TeamWorkbench.tsx`、`team-role-graph.ts`、`team-navigation.ts`、原可视化 CSS、固定 team 工具类型和固定启动器入口。独立的 GraphCanvas 仍供记忆图使用，不属于协作可视化。群聊本身的状态、准备提示及暂停/继续仍属于执行功能。没有将插件场景代码或 React Three Fiber / GSAP 加入客户端 bundle。

## 实现

独立包：`plugins/office`，插件 ID `lumo.office`，版本 0.1.0，工具入口「协作办公室」。通过现有插件安装、启用、停用和工具扩展机制工作。没有自动为所有用户安装，也未发布到 npm 或插件市场。

风格采用暖色立体办公室、圆角家具、可爱的小耳朵员工、电脑、杯子、绿植和饮水机。场景和角色由 Three.js 几何原创实现；Star-Office-UI 仅用于参考办公室隐喻，没有复制其像素素材。

React Three Fiber 管理场景、相机、灯光和点击；GSAP 管理工作时的身体与手部动作、交流走动及交接文件。任务角色对应员工，任务状态对应工作/等待/完成/失败；@ 身份形成交流事件，handoffFrom 形成交接。相机支持转向、缩放与还原。成员列表提供三维点击的键盘替代入口。

回放提供播放/暂停、逐事件前进后退、进度条、0.5/1/2/4 倍速、事件记录定位及回到实时。历史状态仅由此前事件重建，不用最终任务说明或尚未完成的回答补齐过去。旧会话缺事件时按消息起止近似还原并显示提示。详情包含当前角色任务、等待说明、前置依赖、文字输出、工具名称/状态、产物与当前复核摘要。系统减少动态效果、主动关闭动作和隐藏面板均停止相应动画。

## 验证证据

- 插件数据模型：5 项通过，涵盖中文完整角色名、未来数据隔离、最终输出、旧记录顺序和同毫秒事件顺序。
- 桌面全量：48 个文件、310 项通过。记录：`work/office-desktop-tests-final.log`。此前一轮有单轮执行上下文空行差异；最终当前源码全量已通过。
- TypeScript 检查及客户端生产前端构建通过。
- `scripts/verify-office-plugin.mjs`：实际 WebGL 渲染、直接点击三维员工、角色详情、播放/暂停/拖动/实时、会话更新与隔离、375/550/1440 宽度、主题同步通过，页面错误为空。证据：`work/office-qa/result.json` 与该目录截图。
- `scripts/verify-office-client-ui.mjs`：生产 ToolPanel / PluginHost 打开插件、初始化恢复插件页、停用后卸载面板并隐藏入口、旧内置入口消失。证据：`work/office-client-qa/result.json`。
- 原生 WebKit：通过真实 `install_plugin` 接口安装、保存启用状态，确认 WebGL2 画面、成员详情、播放/暂停和实时；快照不含角色身份提示词、思考块或工具参数。`work/office-native/result.json` 是隔离实例；`work/office-installed-native/result.json` 是 `studio.lumo.desktop` 实际用户实例，两者明确区分。
- 实际用户实例中插件代码和面板与当前构建产物逐字节一致。安装目录为 `~/.lumo/plugins/lumo.office`，入口采用宿主原有的原子 release 目录。

本机客户端构建使用 `tauri build --debug --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'`，属于本地开发验收包，未对外发布、未公证。原应用备份在 `work/office-backup/Lumo-before-office.app`；安装前工作区备份在 `work/office-backup/workspace-before-install.json`。插件安装只追加/更新该插件，未用验收夹具覆盖用户会话。

## 使用

进入一个群聊会话，在右侧工具的启动页选择「协作办公室」。可通过员工或成员卡片打开详情，通过底部时间线回放。停用或卸载插件后入口消失，群聊执行不受影响。

可交付安装包：`work/lumo-app-office-0.1.0.tgz`。也可在插件配置中导入 `plugins/office` 目录。

### 最终本机观察

最终客户端已替换到 `/Applications/Lumo.app` 并启动。实际观察到了现有 10 人群聊的办公室画面、员工状态、回放控件和旧记录精度提示；没有用演示会话覆盖用户历史。主窗口现停留在「协作办公室」。最终应用二进制与构建目录 SHA-256 相同，插件启用且脚本/面板与当前产物一致。证据：`work/office-installation-result.json`、`work/office-qa/installed-client-final.png`；`installed-office-panel.png` 为后者的工具面板原图裁剪。

## 0.2.0 — 全窗口办公室与状态驱动行为

本轮按用户反馈改为整个插件视口的 3D 场景，保留浮层工具栏、默认折叠成员列表和右侧执行抽屉。支持鼠标旋转、缩放、右键平移与视角还原。角色采用六类原创程序化模型，共用圆润风格，通过耳形、毛色、配饰、体型和肢体动作区分。

行为由真实任务状态和阶段决定：规划、协调、@ 交流前往会议区；执行返回各自电脑椅坐着工作；评审、交付前往白板；等待、完成和空闲在自己的工位坐着阅读或休息。@ 交流展示后返回原任务区域。员工从当前位置沿走廊移动，离座和返回经过椅子侧面，避开桌面与椅背。历史回放按记录事件还原状态，人物动画属于状态表达，不是逐帧动作录像。

控件使用 `@lumo/ui` 的 Button、Slider，以及 `@lumo/ui/select`；抽屉关闭使用 Lucide X 图标和中文无障碍标签。插件独立打包共享样式，统一 React 解析以避免跨工作区引入两份 React。新增 Slider 在共享 UI 中保留原生 range 的键盘及 ARIA 语义并统一主题外观。

验证：

- 插件模型和行为测试：11 项通过，包括阶段与区域映射、@ 交流后返回、1–24 人工位、路线绕开桌面与椅背、回放信息隔离。
- 浏览器：全窗口、3D 角色点选、旋转、动作开关、成员折叠、抽屉图标关闭、共享 Select 选择速度、回放、会话更新及 375/550/1440 宽度。
- 实际生产 ToolPanel/PluginHost 集成通过；停用插件后卸载界面、入口消失，内置旧协作图入口不存在。
- 桌面 TypeScript 检查通过。
- 使用原生 `install_plugin` 安装启用 `lumo.office` 0.2.0 到本机工作区，WebKit WebGL2、控件、详情与回放检查通过。安装后 panel/entry 字节与构建产物一致。保留用户原会话和工作区，QA 会话仅驻留内存。

产物：`work/lumo-app-office-0.2.0.tgz`。
证据：`work/office-qa/result.json`、`work/office-installed-native/result.json`、`work/office-client-qa/result.json`。
画面：`work/office-qa/office-discussion.png`、`work/office-qa/office-working.png`、`work/office-qa/office-drawer.png`。

原生验收程序在构建后复制独立二进制到验收目录，避免其他并行桌面构建覆盖共享 target 下的二进制，导致刷新验收误启动其他前端。

## 0.3.0 — 无围墙开放办公区、完整协作行程与环境细节

按后续用户澄清，去掉围墙、窗户、房间外边缘和悬浮地台。使用连续地面铺满插件视口，保留旋转、缩放和平移。新增工位台灯、文具、便签、打印台、低收纳柜与灵感板、时钟、绿植、沙发落地灯、脚凳、猫窝、补给推车等，家具放在通道外。

统领者按 coordinatorId 识别并坐在沙发。成员收到 running 事件先前往沙发旁领取任务，completed 事件先提交交付，再返回工位；讨论分析到会议区。EmployeeJourney 为每段动作保留目的地、行走进度、抵达后的停留及返回，连续事件排队执行。修复原先在尚未到达目的地时就被下一事件或交流超时改写目标的问题。回放现在等待各角色完成行程后才推进；暂停冻结，定位重建状态。

16 项模型/行为/回放测试通过，新增覆盖：实际协调者在沙发、完整领取及返回、连续 running/completed 不打断途中目标、抵达后才开始交流停留、暂停和定位、实时批次保留事件顺序。浏览器额外读取与 3D 行程一致的无障碍状态镜像，等待角色真正抵达会议区、沙发领取处、交付处及工位，验证抵达前回放进度不会提前切换。沿用原生 WebKit 安装验收与生产 ToolPanel 集成验收。共享 UI 控件和图标关闭保留。

最新场景：`work/office-qa/office-light.png`。
领取、交付和回放抵达证据：`office-receive.png`、`office-delivery.png`、`office-playback-arrival.png`（同目录）。

## 0.3.1 — 工具栏图标垂直对齐

成员按钮此前使用 Unicode 字符 ♧、⌃、⌄，由字体基线和字形留白决定视觉位置，箭头显得偏上。改为 Lucide Users / ChevronUp / ChevronDown SVG，动作按钮也使用 CircleDashed；仍使用共享 Button。按钮内部显式 flex 居中，文字 span 统一 20px 行高，SVG display:block / flex:none，去除字体字形度量影响。

针对 10 位成员，1100/550/375px 三种宽度和展开/收起两种状态测量，文本与左右 SVG 的垂直中心完全一致（6 组）。证据：work/office-qa/toolbar-result.json、office-toolbar-aligned.png。0.3.1 原生安装验证通过，安装文件与最终构建一致。
