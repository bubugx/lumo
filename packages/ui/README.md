# Lumo UI

客户端与插件共享的 UI 入口。React 界面使用 `@lumo/ui`，模板型插件使用 `@lumo/ui/dom`；选择器使用 `@lumo/ui/select`。通用按钮、输入框、多行输入框、选择器、操作消息和确认框在这里维护。

```tsx
import {Button, Input, Textarea, message} from '@lumo/ui';
import {Select} from '@lumo/ui/select';
import '@lumo/ui/style.css';

<Input aria-label="名称" value={name} onChange={e => setName(e.target.value)} />
<Button className="primary" onClick={() => message('已保存', 'success')}>保存</Button>
```

`Button` 保留浏览器表单语义：表单内非提交按钮显式指定 `type="button"`。React 19 的 `ref`、事件、ARIA 和输入属性完整传递。现有客户端 className 保留，避免改变客户端的尺寸、配色和布局。选择器通过 `classes` 定制触发器、菜单、选项；焦点管理与键盘操作由 Radix 提供。

模板型插件在初始化时调用 `mountControls()`，使动态生成的按钮和表单控件接入相同组件样式。`confirmAction()` 返回 Promise，支持取消、Escape、焦点恢复，适用于禁止原生 confirm 的沙箱。`createId()` 兼容不提供 randomUUID 的 iframe。

## 主题

组件继承 `--surface`、`--soft`、`--text`、`--muted`、`--border`、`--accent`、`--on-accent`。可通过 `--ui-radius`、`--ui-focus` 定制公共外观。基础样式使用低优先级选择器，现有客户端和插件主题可以覆盖。PluginHost 自动注入组件样式与主题；插件发布构建也携带样式。

## 反馈与选择

操作成功、失败、警告统一使用 `message(content, type)`，在顶部显示可关闭、自动消失、最多四条的消息，不移动输入焦点。模态 dialog 内的反馈进入当前顶层 dialog。不要为操作结果新增页面上方/下方的红字、原生 alert 或另一套 toast。`MessageFeedback` 是旧表单错误状态的迁移桥接组件；新的操作直接调用 message。对话执行结果、文件不可用说明和需要长期保留的诊断仍属于业务内容。

导航、工具栏和按钮不可选中；输入、Markdown 正文和文档预览可选中。不要通过禁用整页选择来修复编辑器，也不要移除所有键盘焦点提示。CodeMirror 的动态样式必须使用宿主提供的 CSP nonce。

## 已接入

- Desktop、Web、Admin、web-shared：共享按钮、输入、多行输入与操作反馈。
- Desktop、Design：共享 Radix 选择器，保留各自主题 className。
- Knowledge Studio：模板控件适配、消息、异步确认、Markdown 编辑器的 CSP 与选择策略。
- Agentplay：共享表单控件；Base UI Button 的默认 render 接入共享按钮，保留现有变体与可访问性；消息统一。Vite dedupe React，避免跨工作区组件产生多份 React 运行时。

复选框使用 `Checkbox`（从 `@lumo/ui` 导入），保留原生的 `checked`、`onChange`、`disabled` 和键盘语义，通过共享主题统一外观。不要用普通 `Input type="checkbox"` 代替。选择器使用 `@lumo/ui/select`，弹层默认左对齐触发器并限制在视口内；业务侧可通过现有 `classes` 定制外观。

### Empty · 空内容

统一使用客户端的 Lumo 巫师形象，插图由现有 first-party mascot 压缩而来（320px WebP，约 7KB），内联以支持离线和插件 CSP。默认静态，不额外引入动画或网络请求。

```tsx
import {Empty, Button} from '@lumo/ui';
<Empty title="暂无知识库" description="添加第一份文档，从这里开始积累。">
  <Button className="primary" onClick={importKnowledge}>导入知识</Button>
</Empty>
```

- `title`：当前空状态，简短明确；默认“暂无内容”。
- `description`：可选的一句下一步提示，不放宣传段落。
- `children`：可选操作区，复用 Button；最多一个主要操作。
- `size="compact"`：侧栏、卡片、小面板使用，插图 80px；默认插图 160px。
- `image={false}`：极小空间可关闭插图；`image` 也可传入自定义 React 内容。
- `className` / 标准 div 属性：布局、测试和可访问性集成。
- 组件主题 token：`--empty-title`、`--empty-description`、`--empty-art-surface`，默认跟随应用语义颜色。
- 加载、失败、权限提示保留各自语义，不伪装成“没有数据”。默认不设置 live region，避免多张卡片同时播报。

模板插件可使用安全转义的 `emptyMarkup({title,description,size,action:{id,label}})`（`@lumo/ui/dom` 导出），再按 action ID 绑定监听器；不拼接用户提供的 HTML。

范围进度使用 `Slider`（`@lumo/ui` 导出），保留原生 range 的方向键、Home/End 和 ARIA slider 语义，轨道和滑块统一使用主题 token。业务代码传入 `min`、`max`、`value`、`onChange`、`aria-label`，不依赖系统原生外观。

表单聚焦规范：Input、Textarea、Select、Checkbox、Slider、原生表单和可编辑输入区在鼠标或键盘聚焦时保持原有边框、颜色和背景，不新增描边、边框变色或光晕。复合输入容器也不通过 `:focus-within` 添加边框/阴影。选择器虽由 button 实现，同样遵循表单规范；普通操作按钮保留独立的键盘焦点样式。业务侧不得另加聚焦黑框或主题色光晕。

自定义日期、颜色等弹出式表单触发器添加 `lumo-field-trigger`，复用同一聚焦规范。
