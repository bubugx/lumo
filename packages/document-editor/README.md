# Lumo Document Editor

基于开源 Tiptap 3 的共享 React 富文本编辑器。需求空间与知识空间共用同一套文档结构、样式和交互；不依赖 Tiptap Cloud 或付费 AI Toolkit。

```jsx
import {DocumentEditor, useDocumentEditor} from '@lumo/document-editor';
import '@lumo/document-editor/style.less';
const editor = useDocumentEditor({content: documentJson, onUpdate: ({editor}) => saveDraft(editor.getJSON())});
<DocumentEditor editor={editor} contextTitle="需求标题" onSave={save} />
```

非 React 插件使用 `mountDocumentEditor({parent, document, value, onChange, onSave})`；返回 `getDocument/getValue/focus/destroy`。旧 Markdown 通过 value 导入，富文本保存使用 document JSON，Markdown 是兼容导出而不是全部模块的无损存储格式。

支持文本样式/字体/字号/颜色/高亮/对齐、链接、标题、列表、任务、代码、引用、表格行列与单元格、图片与视频、双栏、提示、折叠、分隔线；`/` 插入模块、`@` 引用配置角色；顶层块拖动排序，也可按钮移动/复制/删除并撤销。

宿主能力：

- `editor.context`（editor.ai）：返回已配置模型与角色的 ID/名称，不暴露密钥。
- `editor.assist`（editor.ai）：仅在用户操作时使用客户端模型网关与可选角色身份，对选区或整篇正文进行多轮辅助。用户审阅后插入或替换；正文变化时阻止应用旧建议。需要完整工具执行时，转交到主会话 Agent 草稿，由用户发送。
- `editor.asset`（storage）：put/read/import 图片与视频，单文件 24MB、每插件 512MB。二进制保存在客户端统一 SQLite 的 document_assets 表，按插件隔离、内容去重。文档 JSON 只存 assetId。
- 网络媒体需用户明确导入，宿主限制公开 HTTP/HTTPS 地址、跳转与大小，验证格式；文档渲染不自动请求外站。
- `composer.write`（composer.write）：将任务草稿与真实角色引用交给当前会话。

`RoleInput` 用富文本角色标签输入评论，持久化为稳定的 `@[角色名](role:id)` 字符串。需求工具返回 mentions 结构，包含角色、正文位置或评论锚点，供 Agent 按需读取。

主题沿用 Lumo CSS tokens，适配明暗主题与窄面板。弹窗正文独立滚动，操作区固定可见；块操作具有键盘/点击替代方式。

验证：`pnpm --filter @lumo/document-editor test`，`node scripts/verify-document-editor.mjs`，`node scripts/verify-requirements-rich-ui.mjs`。

文档 AI 分为三个独立入口：工具栏「AI 辅助」在右侧对话栏持续讨论全文，保留多轮历史；选区「润色」和「续写」点击即生成，使用选区附近的 Popover 展示格式化建议，分别确认替换或插入。文档对话栏可选择模型与角色；快捷操作沿用当前模型，在同一个可编辑内容框里直接调整建议，失败可重试；不自动改写正文。选区工具与 Popover 根据真实坐标、滚动容器及窗口边界定位。空段未聚焦不出现块操作，左侧操作区独立留白，外部点击、Esc 和离开编辑区域会收起块菜单。

AI 对话栏占据宿主文档工作区右侧的完整可用高度，与文档 header 对齐。发送按钮嵌入输入框右下角，应用操作随对应回复显示；评论和文档操作仅占左侧。需求与知识空间将块操作放在外侧窄边距，标题、正文、工具栏左边缘对齐。
