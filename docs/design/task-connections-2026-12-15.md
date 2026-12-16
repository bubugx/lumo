# 会话、任务与插件资源连接

本轮为现有桌面 Tauri / React 工作台的局部扩展，使用 Operate 模式，面向在会话里处理工作、需要持续跟进事项的用户。任务目标是减少会话和任务管理之间的跳转成本，同时把插件资料留在任务上下文中。

## Direction contract

**THESIS:** 用原会话作为持续工作的入口，任务提供状态与审核；事项和资源都由用户明确选择后建立关联。

**OWN-WORLD:** 继承根 DESIGN.md 和现有主题，采用系统字体、Lucide 图标、公共 Button / Input / Checkbox / Modal / Select。正文 13px，辅助信息 12px，资源小标题 14px；新增主操作和移除控件至少 28px。沿用语义色：surface #ffffff / #242424，text #272727 / #eeeeee，muted #666666 / #b3b3b3，border #e8e8e8 / #3c3c3c，strong #292929 / #e9e9e9。亮暗成对随既有主题切换，不引入新配色。

**STORY:** 会话中点“跟进为任务”，由当前 Agent 自动总结名称和说明，用户核对后“确认创建”并看到任务状态；消息里的独立事项围绕所选消息生成草稿，确认后进入待执行并保留来源。任务资源页按需展开来源选择，挂载真实插件资源、读取最新版本、在任务内打开。

**FIRST VIEWPORT:** 会话执行概览的“关联任务”提供低强调的任务入口；关联后同一位置呈现名称、状态和跳转。任务详情沿用现有页签结构，增加“关联资源”，默认只显示已挂载内容和一个“挂载资源”按钮。窄窗页签可横向滚动，资源文字换行。

**FORM:** seed: none (pinned)；用户要求“对用户不打扰并且也要好发现和操作”，因此沿用现有会话、消息菜单和任务详情，局部扩展。

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"。

## 布局与交互

```text
常规会话                        任务详情（常规 / 窄窗）
  执行概览 → [任务名称 · 状态 ↗] 任务 | 执行会话 | 交付与审核 | 关联资源 | 来源记录
  会话内容                      关联资源                    [刷新] [挂载资源]
  消息操作 … → 创建任务         需求文档 / 设计稿 / 部署记录 ↗      [移除关联]
  输入框                        （展开后）来源会话 [选择…]
```

视觉特征是会话中同一位置由创建入口变为真实跟进状态。它属于 Lumo 的会话到执行流程，不额外添加提醒弹层或新仪表盘。新增状态直接呈现，不增加动画；共享控件保留系统减少动态和键盘焦点行为。

创建弹窗只在用户主动打开后总结。生成时显示实际 Agent 名称与状态，并禁用尚未准备好的字段和确认操作；完成后保留可编辑字段、低强调的“重新生成”和明确的“确认创建”。失败提供重试与手动填写，重新生成失败保留上一份草稿；取消会终止请求并恢复来源触发器焦点。该流程遵循 `generative-ai.md` 中用户控制、生成状态与核对结果的要求。任务会话的底部继续使用标准 Agent 控件，显示任务选择的 Agent，不添加独立的执行环境标签。

参考已读取的 HIG：`layout.md › Visual hierarchy`：“Use progressive disclosure to make layouts cleaner and easier to interact with.”；`context-menus.md › Best practices`：“Always make context menu items available in the main interface, too.”；`entering-data.md › Best practices`：“When possible, offer choices instead of requiring text entry.”；`accessibility.md › Mobility` 的 macOS 推荐控件尺寸为 28×28pt。使用 React ARIA 标签和公共 Radix 组件落实。

主题实际色值的对比度：亮色正文 14.94:1、辅助文字 5.74:1；深色正文 13.38:1、辅助文字 7.40:1，均高于普通文字 4.5:1。不增加模糊材质、外部图片或字体资产。

本轮保留 DESIGN.md，不改变既有设计系统。测试与原生视觉验收记录见 docs/qa/task-connections-2026-12-15.md。

会话底部的 Agent 与模型／思考深度选择共用一组局部控件样式：28px 高、9px 水平内边距、完整胶囊圆角、12px 文字与 14px 箭头，背景和展开状态均使用已有语义色。窄容器内同步缩小两者间距与内边距；宽度随文案伸缩。该规则覆盖普通会话、任务会话和侧边会话复用的 ConversationComposerToolbar。
