# Lumo 知识空间

这是一个可独立发布的完整 Lumo 插件，不包含在桌面应用安装包内。

包含知识库导航、文件/目录/站点/文本导入、解析与索引刷新、全文与语义混合检索、来源引用、研究笔记编辑/保存/删除和对话草稿衔接。知识库与 Lumo / Agent 共用，支持自动同步宿主资源变化。笔记复用 `@lumo/document-editor` 富文本编辑器，支持字体、表格、图片/视频、模块布局、拖动排序、角色引用、选区及全文 AI 辅助、⌘/Ctrl S 保存及草稿恢复。旧 Markdown 自动导入，新笔记保存完整富文本 JSON 与兼容 Markdown，模块格式可无损重新打开。全部文档与笔记保存在本机，插件不直接发起网络请求；媒体导入、模型辅助与站点解析均由宿主提供。

本地开发：在 Lumo → 工具配置 → 插件 → 导入插件，先运行 `pnpm --filter @lumo-app/knowledge-studio run build`，再选择本目录，检查权限并启用。仅在左侧提供完整页面入口，使用自定义书本星光图标。顶部无额外插件菜单。调试修改后重新导入。

发布：先在官网注册发布者账户，将 `package.json` 中 `lumo.publisherId` 改成账户 ID。确保 `lumo.manifest` 与 `lumo.plugin.json` 完全一致，然后 `pnpm publish --access public`。在官网提交包名和具体版本，通过审核后出现在市场。本仓库提供 `pnpm run plugin:publish` 命令，要求已登录 npm 并拥有对应包名的发布权限。插件统一由 npm 托管，客户端直接从 npm 下载。

0.2.0 需要客户端 **0.1.31 及以上**。该插件使用宿主 API，不持有模型密钥，文档 AI 通过客户端已配置模型网关执行。选区润色、续写在选区旁预览，全文辅助使用右侧对话栏，均支持流式输出和停止生成；完整 Agent 任务交由主会话。引用动作只填入草稿，由用户确认发送。知识库读取权限覆盖 Lumo 全局资源库及当前关联项目；新增本地文件需要宿主文件选择器明确授权。

构建和验证：`pnpm --filter @lumo-app/knowledge-studio run build`、`pnpm --filter @lumo-app/knowledge-studio run test`；`pnpm run plugin:pack` 自动构建并生成独立 npm 包。
