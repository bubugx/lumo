# 2026-12-15 官方插件发布验收

本次按插件优先、客户端随后发布的顺序执行。九个 npm 插件均已公开发布，`latest`、发布元数据、插件清单、实际 TGZ 内容与 SHA-512 全部核验通过；生产服务器插件目录也已登记并通过公网核验。

| npm 包 | 发布版本 | 最低客户端 |
| --- | --- | --- |
| @lumo-app/agentplay | 0.1.10 | 0.1.13 |
| @lumo-app/deploy | 0.1.7 | 0.1.47 |
| @lumo-app/figma | 0.3.12 | 0.1.53 |
| @lumo-app/git-workspace | 0.1.13 | 0.1.66 |
| @lumo-app/knowledge-studio | 0.2.6 | 0.1.32 |
| @lumo-app/office | 0.4.8 | 0.1.47 |
| @lumo-app/requirements | 0.2.8 | 0.1.53 |
| @lumo-app/team-console | 0.1.8 | 0.1.47 |
| @lumo-app/workflow-studio | 0.2.8 | 0.1.65 |

直接改动包含 Git 工作区的仓库选择、分栏与操作反馈，以及团队执行台的角色、电脑、交接视角和任务详情。共享 UI 修复确认弹窗在已有模态框内的焦点和指针作用域，并修正按钮加载状态下的图标显示。共享样式进入全部九个插件的实际发布包，因此本次统一升级补丁版本。

团队执行台通过宿主声明的能力显示新增操作，缺少新字段的旧快照继续兼容；新协作能力由新客户端提供，本次没有提高最低客户端版本。

## 验证

- 九个插件、AgentPlay viewer 及相关共享包类型检查通过；插件与共享包测试 479 项通过，发布归档回归 6 项通过。
- 九个实际 TGZ 均通过服务器归档验证、元数据与清单一致性检查，以及宿主单文件 2 MiB 限制检查。
- 团队执行台 Chrome 和 WebKit UI 验证通过，覆盖 320、540、1120 宽度，浅色、深色、自定义主题和 12 类交互检查，页面错误为空。
- 本机 macOS 14 的特殊版 WebKit 与仓库 Playwright 1.64.1 在空白页面创建阶段存在 `PushAPIEnabled` 协议不兼容。WebKit 验证使用忽略目录内的 Playwright Core 1.59.1 运行同一测试脚本，未修改仓库依赖或发布归档。
- npm 公开元数据存在传播延迟；发布认证完成后连续提交剩余包，再统一等待传播并下载校验。途中一次 DNS 解析失败经重试恢复，没有对已接受的版本重复发布。
- 生产服务器九个目录项的版本和完整性均与已固定的 TGZ 一致，API 健康。

发布归档与完整机器记录位于 `work/plugin-release-20261215/`。`packages/packages.json` 记录每个 TGZ 的实际字节数、路径和 SHA-512；`npm-public-verification.json` 保存公开包验证；`server-catalog-verification.json` 保存公网目录核验。后续登记使用同一 `--prepared-directory`。

服务器保留归档 `/opt/lumo/shared/plugin-packages/20261215/`，登记前通过 SQLite 在线备份 API 创建并检查数据库备份 `/opt/lumo/shared/backups/lumo-20261215T010849Z.sqlite`。

本次插件 UI 检查使用明确的生产组件与受控快照。真实模型、原生多实例和手机协助配对的其他本地验收范围另见 `collaboration-role-device-2026-12-15.md`，不将浏览器 UI 测试当作物理设备验收。
