# 需求空间完成度核对：0.1.31

本次核对保留原始插件目标与后续编辑器、分组、流程图、发布要求，不以已实现的功能缩小验收范围。

## 原始目标

| 要求 | 当前实现与直接证据 | 结论 |
| --- | --- | --- |
| 产品角色可以创建、管理、编辑需求 | `plugins/requirements/src/app.jsx` 提供列表、详情和编辑；`work/deploy/requirements-qa/result.json` 覆盖无 Git 会话创建、保存、分页、搜索与归档恢复 | 已验证 |
| 独立管理台管理历史需求 | 左侧贡献入口见 `plugins/requirements/lumo.plugin.json`；真实 React PluginHost 浏览器验收包含 52 份文档分页、状态筛选及归档恢复 | 已验证 |
| Tiptap 富文本编辑与查看 | `packages/document-editor` 被需求空间与知识空间复用；`work/deploy/document-editor-qa/result.json` 的 15 项流程覆盖格式、模块、拖动、媒体导入/解码/重开以及预览 | 已验证 |
| 划词、划段和整篇评论 | 浏览器真实 DOM 选区评论、UTF-16 锚点、高亮、普通评论、回复、解决/重开；正文修改后的锚点与冲突由原生接口处理 | 已验证 |
| 记录需求状态并流转 | 默认开发流程、自定义阶段、分支与回退；`requirements-qa/result.json` 包含真实状态切换和流程图布局保存重开 | 已验证 |
| 记录开发、测试、评审等需求活动，绑定执行与产出 | 原生评论保存 kind、actor、executionId、artifact；浏览器流程验证开发活动关联；已安装客户端实际 MCP 生成测试角色评论及产出引用 | 已验证 |
| Agent 能直接创建、编辑、管理、评论、划线和切换状态 | 清单声明十项工具：list/get/bound/create/edit/comment/resolve/status/bind/archive；浏览器加原生 SQLite/MCP 验收完整十项闭环，停用撤权亦通过 | 已验证 |
| 右侧工具入口与会话绑定 | 清单包含 tool 贡献入口；真实 PluginHost 验收 A/B 会话切换、关联搜索多选和当前会话创建自动绑定；原生 WebKit 验证双会话/项目关联 | 已验证 |
| 真实启动并验收功能和 UI | `work/deploy/requirements-native/result.json` 验证 Tauri/WebKit、CSP 下资源、宿主接口和增量输出；浏览器截图与布局检查覆盖明暗主题及窄面板 | 已验证 |

## 后续补充要求

| 范围 | 直接证据 | 结论 |
| --- | --- | --- |
| 统一表格、顶层未分组需求、可管理的自建分组 | `requirements-qa/result.json` 的统一表头、分组创建/改名/成员/删除流程；`requirements-group-transaction-tests.log` 的原子事务与冲突验证 | 已验证 |
| 默认预览，手动编辑恢复草稿 | 浏览器实际关闭重开，断言预览及非 contenteditable 后再手动恢复原草稿 | 已验证 |
| 状态流程图增删节点、连线、拖动、缩放 | `verify-rich-requirements.mjs` 使用真实鼠标拖动和键盘删除连线，保存后重开检查坐标 | 已验证 |
| 甘特图及展开查看，右栏拖动 | 浏览器验证计划/实际活动、展开宽度、点击定位及鼠标/键盘调宽 | 已验证 |
| 正文、评论 @角色及主会话 @需求 | 浏览器与原生两种通路验证角色关注点与主会话引用；全文通过工具按需读取 | 已验证 |
| AI 润色、续写、整篇对话及流式输出 | 共享编辑器 15 项流程；原生 IPC Channel 提前增量与取消；真实 WebKit 文本框在完成前出现内容 | 已验证 |
| 弹窗展开时输入框黑框闪烁 | `editor-focus-qa/result.json`：355 次采样，自动生成期间不聚焦文本框，随后鼠标/Tab 仍可输入；原生 WebKit 59 次样式采样通过 | 已验证 |
| 本机覆盖更新，保留数据 | `release-0.1.31-local-install.json` 与 `release-0.1.31-installed-verify.json`：实际客户端 0.1.31，12 个会话消息保留，四插件脚本/样式哈希匹配 | 已验证 |
| 实际发行二进制的 Agent 工具写入 | `release-0.1.31-agent-tools.log` 使用 `/Applications/Lumo.app/Contents/MacOS/lumo`，只在独立 QA 实例中创建需求、幂等重试、评论、流转和读取 | 已验证 |
| 客户端构建并发布到服务器 | `release-0.1.31-public-downloads-verified.json`：两种 Mac、Windows 安装包及签名归档共五份公网字节/哈希校验；三平台更新检测和当前版本 204 均通过 | 已验证 |
| 插件 npm 正式发布和整站部署 | 客户端发行不等于插件正式发布；`release-0.1.31-status.json` 仍标记 npm 四包待账号验证、fullSiteDeployed=false | **未完成：等待 npm 身份验证** |

## 验收边界

浏览器的 Tauri 传输替身连接真实原生 SQLite 测试进程；原生 UI 另以真正 Tauri/WebKit 验证。AI 网关使用可控制的 HTTP 模型端验证流式和错误行为，不据此声称全部第三方供应商均通过。Windows 已完成交叉编译和签名打包，本次没有 Windows 系统内运行证明。

当前清单中需求空间、知识空间的最低客户端版本是 **0.1.31**。运行兼容性以当前 `lumo.plugin.json` 与安装检查为准，本版验收记录见 `docs/qa/document-editor-0.1.31.md`。

发布前已修正两插件 README 中遗留的 0.1.29/0.1.30 兼容性说明，并补充当前分组、流程图、默认预览与流式 AI 的实际用法。`work/deploy/release-0.1.31-plugin-packages-verified.json` 验证四个待发布 tarball 的清单与 package.json 完全相同，脚本、面板和 README 与工作区逐字节一致，并记录各包的 SHA-512 完整性值。此后没有在后台重新发起 npm 验证。

结论：原始插件目标与本轮 UI/编辑能力已有直接验证证据；整套发布还未完成，因此不将线程目标标记完成。当前 npm 发布命令均已结束，验证链接已失效。最终安装资产校验见 `work/deploy/release-0.1.31-final-installed-assets.json`：本机四插件的脚本、面板及图标与工作区一致；README 在发行 tarball 内校验，原生安装器不复制 README。下一步需要用户在线完成新一轮 npm 身份验证，四包公开可读且与本地清单/安装包一致后再执行整站部署及公网验收。

追加 UI、状态画布、底部留白与性能修复的验收记录见 `docs/qa/editor-workflow-refinements-0.1.31.md`。当前完整需求回归 28 项、共享编辑器 16 项通过；最终插件安装及发行包哈希已更新到发布状态文件。
