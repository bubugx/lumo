# 需求与共享编辑器追加验收：0.1.31

本批对应 2026-11-14 用户追加的边框、布局、状态流程和模式切换性能反馈。

## 实现

- 正文编辑区在默认、聚焦与预览状态均无输入框边框、原生 outline 或 box-shadow；保留表格、引用和工具栏自身的边线。
- 知识笔记与需求标题无输入框边框或下划线。需求标题、正文、占位文字与空正文提示共用左侧基线。
- 移除需求文档摘要和表格之间的额外分隔线；状态标签按内容收缩，搜索聚焦由外框独占。
- 文档标题、工具栏和正文填满左侧可用宽度；管理台按剩余高度布局，页脚下方只留 8px。
- 交付进度展示具名状态按钮，点击流程允许的目标直接切换，自动记录真实手动操作说明；当前和未配置的流转不可点击，后端仍验证配置。
- 流程画布用平移变换替代受内容尺寸限制的滚动，支持滚轮按指针位置缩放；图上添加/删除、双击新增、拖拽连接预览、键盘移动和删除连线、适应画布及布局持久化。
- 编辑模式在同一个 Tiptap 实例同步切换；阅读切回时不再重建未修改的正文。评论装饰按文档对象与评论集合缓存，无有效划段评论时不扫描全文。共享扩展只初始化一次，键盘处理不再随每次父组件渲染重复注册。

## 性能实测

相同 Chrome 真实 PluginHost、相同原生 SQLite 后端、400 段中文正文，连续 6 次真实点击。计时从编辑按钮 click 开始，到正文 contenteditable 且工具栏均出现在下一次绘制为止。

| 指标 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 平均耗时 | 3542.37 ms | 10.80 ms |
| 最慢一轮 | 3727.00 ms | 18.10 ms |

原始记录：`work/deploy/requirements-mode-benchmark/before.json` 与 `after.json`。这是本机受控测试的结果，不代表所有机器与文档规模。

## 验证记录

- `work/deploy/editor-borderless-qa.log`：共享编辑器及实际知识空间 16 项交互通过，包含明暗主题标题和正文聚焦样式。
- `work/deploy/requirements-refinements-qa.log`：12 项追加交互通过，包括真实鼠标平移、滚轮缩放、拖拽连线、节点图上增删、保存重开、状态按钮切换及空正文对齐。
- `work/deploy/editor-requirements-canvas-tests.log`：共享编辑器、需求和知识空间的 8 项现有测试通过。
- `work/deploy/requirements-canvas-borderless-qa.log`：完整需求回归 28 项通过。
- `work/deploy/requirements-native/result.json`：原生 WebKit 的标题/正文聚焦无边框与对齐验证通过，另有 151 次 AI 弹窗样式采样。
- `work/deploy/requirements-footer-qa/result.json`：1920px 与 700px 窗口下，页脚距插件底部均为 8px。
- `work/deploy/plugin-install-0.1.31-canvas-final/result.json` 与 `release-0.1.31-installed-verify.json`：本机两个插件已更新，四插件资产哈希和实际 MCP 读取通过，12 个会话消息完整保留。

本批通过插件包更新，不改变已发行客户端的版本。npm 正式发布和整站部署仍需先完成 npm 账号身份验证；此前失效的验证链接不可复用。
