# Lumo UI

客户端与插件共享的 UI 入口。React 界面使用 `@lumo/ui`，模板型插件使用 `@lumo/ui/dom`；选择器使用 `@lumo/ui/select`。通用按钮、输入框、多行输入框、选择器、操作消息和确认框在这里维护。

```tsx
import {Button, Input, Textarea, message} from '@lumo/ui';
import {Select} from '@lumo/ui/select';
import '@lumo/ui/style.less';

<Input aria-label="名称" value={name} onChange={e => setName(e.target.value)} />
<Button className="primary" onClick={() => message('已保存', 'success')}>保存</Button>
```

`Button` 保留浏览器表单语义：表单内非提交按钮显式指定 `type="button"`。React 19 的 `ref`、事件、ARIA 和输入属性完整传递。客户端与插件共享尺寸、颜色和交互状态，现有 className 只负责业务布局和专用组件。选择器通过 `classes` 定制触发器、菜单、选项；焦点管理与键盘操作由 Radix 提供。

模板型插件在初始化时调用 `mountControls()`，使动态生成的按钮和表单控件接入相同组件样式。`confirmAction()` 返回 Promise，支持取消、Escape、焦点恢复，适用于禁止原生 confirm 的沙箱。`createId()` 兼容不提供 randomUUID 的 iframe。

## 主题

组件继承 `--surface`、`--soft`、`--text`、`--muted`、`--border`、`--accent`、`--on-accent`。可通过 `--ui-radius`、`--ui-focus` 定制公共外观。基础样式使用低优先级选择器，现有客户端和插件主题可以覆盖。PluginHost 自动注入组件样式与主题；插件发布构建也携带样式。

## 反馈与选择

操作成功、失败、警告统一使用 `message(content, type)`，在顶部显示可关闭、自动消失、最多四条的消息，不移动输入焦点。模态 dialog 内的反馈进入当前顶层 dialog。不要为操作结果新增页面上方/下方的红字、原生 alert 或另一套 toast。`MessageFeedback` 是旧表单错误状态的迁移桥接组件，支持字符串及由文本、数组和元素 children 组合的错误；新的操作直接调用 message。对话执行结果、历史失败记录和需要长期保留的诊断仍属于业务内容。

读取失败且需要重试入口时使用 `ErrorState`：详细原因通过 Message 通知，内容区保留中性的恢复提示和重试按钮。不要因移走红色错误条而删除恢复操作。JSON 等连续输入的校验在离开编辑器或提交时通知，避免每次按键都弹消息。

```tsx
import {ErrorState, Button} from '@lumo/ui';
<ErrorState error={error} title="无法读取文件">
  <Button className="secondary" onClick={reload}>重试</Button>
</ErrorState>
```

导航、工具栏和按钮不可选中；输入、Markdown 正文和文档预览可选中。不要通过禁用整页选择来修复编辑器，也不要移除所有键盘焦点提示。CodeMirror 的动态样式必须使用宿主提供的 CSP nonce。

## 已接入

- Desktop、Web、Admin、web-shared：共享按钮、输入、多行输入与操作反馈。
- Desktop、Design：共享 Radix 选择器，保留各自主题 className。
- Knowledge Studio：模板控件适配、消息、异步确认、Markdown 编辑器的 CSP 与选择策略。
- Agentplay：共享表单控件；Base UI Button 的默认 render 接入共享按钮，保留现有变体与可访问性；消息统一。Vite dedupe React，避免跨工作区组件产生多份 React 运行时。

复选框使用 `Checkbox`（从 `@lumo/ui` 导入），保留原生的 `checked`、`onChange`、`disabled` 和键盘语义，通过共享主题统一外观。不要用普通 `Input type="checkbox"` 代替。选择器使用 `@lumo/ui/select`，弹层默认左对齐触发器并限制在视口内；业务侧可通过现有 `classes` 定制外观。

### Empty · 空内容

默认使用 Inbox 线性 SVG。客户端与插件应通过 `image={<业务图标/>}` 使用符合业务的 SVG 图标，如 Git 分支、工作流、设计画框、服务器、知识书籍。内容空态不使用全局 mascot；Lumo 形象保留在欢迎页、引导和桌面陪伴等专用场景。静态图标不引入网络请求。

```tsx
import {Empty, Button} from '@lumo/ui';
<Empty title="暂无知识库" description="添加第一份文档，从这里开始积累。">
  <Button className="primary" onClick={importKnowledge}>导入知识</Button>
</Empty>
```

- `title`：当前空状态，简短明确；默认“暂无内容”。
- `description`：可选的一句下一步提示，不放宣传段落。
- `children`：可选操作区，复用 Button；最多一个主要操作。
- `size="compact"`：侧栏、卡片、小面板使用，缩小外部留白；SVG 图标容器统一 48px，图标 30px。
- `image={false}`：极小空间可关闭插图；`image` 也可传入自定义 React 内容。
- `className` / 标准 div 属性：布局、测试和可访问性集成。
- 组件主题 token：`--empty-title`、`--empty-description`、`--empty-art-surface`，默认跟随应用语义颜色。
- 加载、失败、权限提示保留各自语义，不伪装成“没有数据”。默认不设置 live region，避免多张卡片同时播报。

模板插件可使用安全转义的 `emptyMarkup({title,description,size,action:{id,label}})`（`@lumo/ui/dom` 导出），再按 action ID 绑定监听器；不拼接用户提供的 HTML。

范围进度使用 `Slider`（`@lumo/ui` 导出），保留原生 range 的方向键、Home/End 和 ARIA slider 语义，轨道和滑块统一使用主题 token。业务代码传入 `min`、`max`、`value`、`onChange`、`aria-label`，不依赖系统原生外观。

表单聚焦规范：Input、Textarea、Select、Checkbox、Slider、原生表单和可编辑输入区不新增外部 outline、黑框或主题色光晕。选择器虽由 button 实现，同样遵循表单规范。共享组件管理键盘焦点提示，普通操作按钮使用柔和的内部细线；业务侧不再各自覆盖焦点样式。

自定义日期、颜色等弹出式表单触发器添加 `lumo-field-trigger`，复用同一聚焦规范。

## 客户端与插件公共组件规范

客户端与插件统一使用 `@lumo/ui` 的 Button、Input、Textarea、Checkbox、SearchInput，选择器使用 `@lumo/ui/select`，插件任务弹窗使用 `@lumo/ui/dialog` 的 Modal，客户端复用现有 Modal，操作确认使用 `confirmAction`。专用抽屉、颜色面板和文档编辑器保留业务语义，不再定义另一套通用表单控件。

`packages/plugin-build` 在插件样式之后统一注入 `plugin.less`；AgentPlay 的独立构建也注入同一文件。通用组件的尺寸、颜色、圆角和状态在此维护，插件的局部 CSS 只负责业务布局，不覆盖这些基础规范。宿主客户端不受插件专用层影响。

- 单行表单控件统一高 32px、圆角 7px、字号 12px，组合搜索框外部 32px、内部 30px。多行输入框由内容任务决定高度。
- 输入、选择器使用同一柔和底色与文字 token。输入聚焦不新增 outline、黑框或光晕；普通按钮保留柔和的内部键盘焦点提示。
- 公共表单使用 `--ui-field-background`、`--ui-field-hover`、`--ui-field-border`。暗色模式从主题 surface / text 计算稍亮的填充和轻边界，输入、选择器、模型与日期时间触发器保持一致；不要通过加深到接近页面背景来区分控件。
- Select 默认在选项超过 5 项时显示搜索，短列表直接展示；按完整选项数决定，不随搜索结果数量变化。搜索匹配名称、描述与分组；支持方向键选择、键盘输入定位、Enter 确认、Escape 关闭及无结果提示。自定义选择面板复用 `shouldShowSelectSearch`，业务代码不各自设定阈值。
- Modal 提供统一标题、关闭按钮、内边距、原生焦点约束、Escape 与焦点恢复；确认框复用相同颜色、圆角和按钮尺寸。
- 客户端弹窗内容间距 20px、圆角 12px，底部操作区复用 `modal-actions`，不随长表单内容滚走。普通复选框和单选框统一 16px。
- 面板分隔条的鼠标悬停、拖动不新增亮色边框、背景高亮或光晕，保留原有分隔线和拖动热区；鼠标拖动不主动聚焦分隔条。键盘焦点与方向键、Home / End 调整能力保留。
- 公共悬停反馈 120ms、弹层入场 180ms、退出 120ms；尊重系统减少动态效果，高频刷新不触发布局动画。
- 模板插件空态使用 `emptyMarkup({icon:'book'|'note'|'search', ...})`，图标为内置 SVG，不能拼接任意 HTML。

无边框规则只能匹配普通表单和操作按钮。流程节点、画布终点、卡片、表格等结构即使用 button 实现，也必须保留自身边界；禁止通过全局 `.lumo-button { border-color: transparent !important }` 一并抹去。工作流完成与停止节点使用完整的圆角块背景和 1px 主题边框。

管理目录页（Skills、MCP、规则、知识库、角色等）内容统一居中，最大宽度 760px，窄窗口自动收缩。搜索、列表、导入页选择器与底部操作共用同一内容边界；长导入列表内部滚动，不把提交按钮挤出视口。

```tsx
import {Modal} from '@lumo/ui/dialog';
<Modal title="新建分支" onClose={close} initialFocus="input">
  <form onSubmit={createBranch}>…</form>
</Modal>
```


插件操作反馈：`Button loading={pending}` 会展示公共旋转图标、设置 `aria-busy` 并防止重复提交。`ToolIconButton` 同样支持 loading；耗时操作应同时提供简短的状态文字。`message(title, 'error', {description, details})` 分别承载简短标题、可采取的下一步与折叠的原始诊断，避免把多行日志全部铺成通知。暂存等高频、结果直接体现在列表中的操作不弹成功消息。

选择菜单的最小宽度为 300px（受当前视口限制），长名称在菜单中换行显示；触发器仍可按业务布局限制宽度。菜单不能继承触发器的省略样式。

该宽度规范也适用于客户端的 `select-content`。搜索栏复用 `lumo-composite-field`，内部输入添加 `lumo-composite-input`，只由外层绘制背景和圆角，避免出现两层输入框。

页面内容切换直接显示目标页面，不添加滑动、缩放或淡入淡出动画，包括设置返回会话、设置分类及插件内部切页。按钮悬停、菜单、加载反馈与用户主动触发的滚动仍按各自组件规范处理；不要对整个页面添加 `transition: all`，也不要为了切页重新挂载保留状态的插件。

统一交互规范以根目录 [DESIGN.md](../../DESIGN.md) 为准。公共样式提供 `--motion-fast`（120ms）、`--motion-enter`（180ms）、`--motion-exit`（120ms）及进退场 easing；菜单原点跟随 Radix 的实际触发与碰撞结果。

应用内不提供或保存动效开关，过渡动画默认开启，旧版保存的关闭配置不再生效。系统减少动态效果仍实时同步到已打开的插件，CSS 同时响应系统偏好与插件的 `data-motion="reduce"`。脚本使用 `@lumo/ui/motion` 的 `isReducedMotion()`、`canAnimate()`、`subscribeMotion(callback)`，React 场景使用 `useMotion()`；后两者同时感知宿主隐藏与文档可见性，用于停止渲染循环并及时清理动画。`useMotion` 表示当前允许动态效果，插件自己的“动作暂停”只能进一步限制，不能覆盖系统偏好。

通知自动关闭计时在悬停、键盘焦点进入、展开详情和文档后台时暂停。替换和超量移除会清理旧计时器；`duration: 0` 持续显示，显式返回的 dismiss 不触发 onClose。确认与弹窗关闭应恢复触发位置，刷新按钮保留焦点、使用 `aria-disabled` 和同步锁防止忙碌期间重复操作，不人为延长真实请求。

深色模式的普通主要按钮统一使用 `--ui-primary-background` / `--ui-primary-foreground`，显示深灰底与浅色文字；悬停使用 `--ui-primary-hover`，禁用使用 soft / muted。强调色仍用于选择和图形语义，不直接反转成白色按钮背景。危险操作保持原有 danger 颜色；模板 `.button` 与 Git 主要操作也遵循同一深色规则。
