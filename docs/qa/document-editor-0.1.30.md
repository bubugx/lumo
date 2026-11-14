# 共享文档编辑与需求管理验收

客户端0.1.30；需求空间、知识空间0.2.0；共享内部包 @lumo/document-editor 0.1.0。

## 已完成实现

开源 Tiptap 3 共享编辑器：丰富格式、图片视频、表格、任务、双栏/提示/折叠模块、拖动与按钮排序、角色正文与评论标签。富文本 JSON 保存并兼容旧 Markdown；媒体统一 SQLite 存储。AI 使用宿主既有模型网关，支持选区/全文、多轮预览、确认应用、过期保护和完整主会话 Agent 草稿交接。

需求合并单 header，管理台按项目/游离需求/自建标签分组，自定义阶段/分支/返工/完成状态，处理角色、排期、计划与实际活动甘特图及记录定位。主会话 @需求按需读取正文。

## 通过验证

- pnpm check 与 pnpm test：work/deploy/document-editor-final-check.log 和 document-editor-final-tests.log。
- Rust全量597 passed、0 failed、36 ignored：document-editor-final-native-tests.log。
- 共享编辑器12项真实浏览器流程：文字格式与撤销、实际拖动、表格及模块、任务勾选与同行排版、/与@、跨格式查找替换、公开网络图片导入、本地图片视频实际解码与保存重开、选区AI、全文AI及过期/交接、375/700/1200明暗主题、实际知识空间富文本重开。证据 work/deploy/document-editor-qa/result.json。
- 需求22项真实React PluginHost+原生SQLite/MCP浏览器流程：评论锚点、冲突、多关联、归档分页、属性、分支回退、角色评论、甘特图定位、分组、自定义状态筛选、主会话引用、停用撤权等。证据 work/deploy/requirements-qa/result.json。
- 实际 macOS Tauri/WebKit：统一存储、详情与锚点、多关联、CSP下blob图片解码、角色上下文、排期、JSON。证据 work/deploy/requirements-native/result.json。
- 实际 Lumo --tools-mcp 按需发现十项需求工具，创建幂等、角色活动与状态读写：work/deploy/requirements-agent-tools.json。
- 每轮产物目录随本轮输入传递，系统指令稳定；回归验证连接复用、轮次隔离和当前目录，不重放历史用户请求。

AI 经真实原生网关调用受控HTTP模型测试端，验证配置、角色、历史和429错误处理；未宣称验证所有外部模型供应商。Windows本批完成交叉编译签名打包，未进行Windows系统内运行验收。

长流程Chrome自动化在反复切换视口/沙箱后曾丢失鼠标事件。固定模拟屏幕尺寸并关闭测试浏览器的site isolation trials后22项通过。生产沙箱和CSP未放宽。独立Chrome流程及实际macOS WebKit另行通过。

## 安装与发布

三个桌面包及签名更新源均通过公网大小、SHA256、签名及升级检测，证据 work/deploy/release-0.1.30-public-downloads-verified.json。本机 /Applications/Lumo.app 已更新，12个原会话及消息保留，见 release-0.1.30-local-install.json。插件最终包和整站发布进度见 work/deploy/release-0.1.30-status.json；npm验证待完成时不记录整站已部署。

## 编辑器交互与需求布局补充验收（11月14日）

- 项目、游离需求、标签分组标题左对齐，保留整行展开收起。
- 标题区域与编辑区域外框同宽同左边，标题文字和正文使用同一内容起点。块工具预留独立空间，375/700/1200宽度均验证不遮挡正文。
- 空白段落未聚焦不显示块工具；管理菜单仅点击手柄展开，支持Esc、外部点击与离开编辑区域收起；真实拖动排序与撤销验证通过。
- 状态、更新时间和版本归于header左侧，优先级与管理操作集中右侧。需求右栏支持指针拖动、方向键/Home/End调宽并保存插件设置。
- 甘特图提供展开查看，按天/周及适应窗口保留，点击时间条关闭展开视图并定位活动记录。
- 选区菜单根据Tiptap实时坐标和滚动容器边界定位；润色、续写独立一键生成，在选区旁Popover预览、确认替换或插入。
- 工具栏AI辅助使用独立右侧对话栏，支持多轮全文讨论和历史传递，Markdown格式化预览；点击确认后应用，生成期间正文改动仍受保护。
- 最新证据：work/deploy/document-editor-qa/result.json（15项）、requirements-qa/result.json（23项）、requirements-rich-qa/rich-result.json（7项）、requirements-native/result.json、document-editor-ui-check.log、document-editor-ui-tests.log。AI仍使用真实宿主网关与受控HTTP模型端验收。

## 评论输入框补充调整

- 发布按钮固定在一体输入框内部右下角，底部预留文字空间；清除富文本内部的重复边框。
- 移除用户评论中的类型选择和手填关联执行字段，继续通过 `@` 角色标注关注对象；Agent 写入的开发、评审活动及产出关联仍保留。
- 修正 620–700px 宽度下隐藏拖动条后，讨论栏误落入窄网格列的问题，窄面板改用上下布局。
- 本轮完整浏览器流程日志：`work/deploy/comment-composer-final-qa.log`；覆盖明暗主题、375/700/1000/1560 宽度、评论发布、回复、角色标注与持久化。
