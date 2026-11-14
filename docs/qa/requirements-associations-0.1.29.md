# 需求空间多会话与项目关联验收

对应客户端 0.1.29、需求空间 0.1.1（最低客户端 0.1.29）。

## 行为与实现

- 管理台新建需求时，点击“关联会话与项目”展开搜索与多选，支持已有会话和项目；可不关联创建独立需求。
- 会话右侧工具内新建时，先读取最新会话上下文，默认选中当前会话；可在创建前调整。
- 详情页“管理关联”显示所有已选目标，可添加、移除并统一保存。移除只解除关联，不删除文档、会话、项目或讨论。
- 一个需求可关联多个会话/项目，一个会话可发现多份需求；项目关联对项目内会话生效。右侧选择器切换需求并保留默认打开项，不强制增加直接会话关联。
- 目标目录只返回名称和 ID 等必要元数据，不返回聊天正文或磁盘路径；新增目标在宿主再次校验，移除或归档的目标不可新增关联。
- 关联记录在客户端主数据库 requirement_links 表中，以插件、需求、目标类别和目标 ID 隔离。旧 requirement_bindings 原子迁入，并保留会话默认打开记录；迁移有一次性回执，解除不会复活。
- 关联更新受需求版本与 commandId 保护。弹窗打开时固定编辑基准版本，后台刷新不会悄悄更新此基准；外部修改后旧弹窗保存报冲突并保留选择。
- 修复详情页返回列表时，旧异步刷新响应可能重新打开旧详情的问题。

## 已完成测试

1. `pnpm run check` 通过，见 work/deploy/release-0.1.29-check.log。
2. `pnpm test` 通过，见 work/deploy/release-0.1.29-tests.log。
3. 原生全套测试 588 passed、0 failed、36 ignored，见 work/deploy/release-0.1.29-native-tests.log。新增测试覆盖旧关系一次迁移、空关联创建、多会话/项目继承、删除不复活、非法目标原子回滚、幂等重试、其他会话默认项保留、项目默认选择不增加直接关联及归档隐藏。
4. Chrome 实际 React PluginHost + 原生 SQLite/MCP 的 16 项 UI 流程通过，见 work/deploy/requirements-qa/result.json 和 requirements-associations-ui.log。新增流程使用真实鼠标点击搜索多选两会话与一项目，管理增删、重开持久化、项目内/外可发现性、会话内创建默认关联，并验证弹窗编辑期间 MCP 修改关联后旧保存不会覆盖。
5. 实际 macOS Tauri/WebKit 验证通过：共享存储、富文本详情、评论高亮、targets 元数据、两会话/一项目关联及独立需求不抢占当前默认项，见 requirements-native/result.json 和 requirements-associations-webkit.log。
6. 实际 Lumo --tools-mcp 仍可按需发现 10 项需求工具并完成创建、角色活动和状态读写，见 requirements-associations-agent-tools.log。

截图：requirements-qa/screenshots/requirements-create-associations.png、requirements-associated-detail.png；需求详情的 375/700/1000/1560 浅深主题检查仍通过。

## 发布记录

客户端与插件安装、服务器发布的最终状态单独记录在 work/deploy/release-0.1.29-status.json。npm 插件公开发布需要本人完成平台身份认证；客户端包上传可以独立进行。Windows 本轮只有交叉编译，不声明实际系统运行验收。

本机已覆盖安装客户端 0.1.29 和需求空间 0.1.1，原生安装器验证 12 个会话消息保留。安装后的实际程序 --plugin-mcp 读取现有 1 份需求及新关联字段成功；四插件当前生效的不可变资源与最终构建 SHA 一致。证据见 work/deploy/release-0.1.29-installed-verify.json、release-0.1.29-local-install.json 和 plugin-install-0.1.29/result.json。

客户端 0.1.29 三平台包已上传服务器并启用签名更新。公网逐个下载校验包体大小与 SHA-256；从 0.1.28 到 0.1.29 的三平台更新地址与签名一致，当前 0.1.29 返回 204，HTTPS 与 /health 正常。见 work/deploy/release-0.1.29-public-downloads-verified.json。Android 保持 0.1.13。整站及三份新插件的 npm 公开发布仍等待 npm 本人认证。
