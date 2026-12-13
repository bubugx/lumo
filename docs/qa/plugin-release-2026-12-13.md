# 2026-12-13 官方插件发布

本次先完成插件发布，再合并客户端、后台及移动端改造并发布。固定插件源码与实际 TGZ 已独立验证；正式代码统一提交到 main。

| npm 包 | 发布版本 | 最低客户端 |
| --- | --- | --- |
| @lumo-app/agentplay | 0.1.9 | 0.1.13 |
| @lumo-app/deploy | 0.1.6 | 0.1.47 |
| @lumo-app/figma | 0.3.11 | 0.1.53 |
| @lumo-app/git-workspace | 0.1.12 | 0.1.66 |
| @lumo-app/knowledge-studio | 0.2.5 | 0.1.32 |
| @lumo-app/office | 0.4.7 | 0.1.47 |
| @lumo-app/requirements | 0.2.7 | 0.1.53 |
| @lumo-app/team-console | 0.1.7 | 0.1.47 |
| @lumo-app/workflow-studio | 0.2.7 | 0.1.65 |

主要改动包括插件源码迁移到 TypeScript/Less、共享表单和弹窗规范、Git 提交图与评审阻断、Design 画布与面板交互、知识编辑器及插件加载反馈。Git 新增的本地标签删除需要下一版宿主接口，因此最低客户端为 0.1.66；服务器可以提前登记该包，现有 0.1.65 客户端需要等待客户端更新。

验证在独立工作树中从冻结 lockfile 安装依赖后执行：

- 九个插件、AgentPlay viewer 和六个共享包的 TypeScript 检查通过。
- 插件及共享包 474 项测试通过；发布和实际打包回归 6 项通过，共 480 项。
- 九个 npm TGZ 构建和归档校验通过，包内 npm 元数据与插件清单一致，JavaScript/panel/icon 均存在，宿主 2 MiB 单文件限制通过。
- 九个实际 TGZ 均经服务器现有 JavaScript 归档校验器检查通过，无需部署尚在改造的服务端代码。
- AgentPlay Chromium 沙箱验收通过：导航、路径隐私、导出/导入、主题桥接、统计/健康/调优界面，无页面错误和外部请求。验收脚本更新为操作共享选择器的可访问选项。
- 知识插件空态测试修正为验证默认安全图标及不可信属性过滤，保留文本和 action ID 转义断言。
- 工作区依赖规范检查和 `git diff --check` 通过。

固定发布物位于本工作树 `work/plugin-release-20261213/packages/`，`packages.json` 记录实际字节数、SHA-512 和归档路径。发布使用 `--prepared`，服务器登记使用相同 `--prepared-directory`，避免开发中的原工作区改变发布目标。

发布状态：九个版本已公开发布到 npm，latest、元数据、实际 TGZ 字节及 SHA-512 全部核对通过；服务器登记及公网目录版本/完整性校验通过，API 健康。服务器归档位于 `/opt/lumo/shared/plugin-packages/20261213/`，登记前数据库备份为 `/opt/lumo/shared/backups/lumo-20261213T080622Z.sqlite`。npm 发布接受后公开元数据存在传播延迟，发布脚本已增加有界重试并通过对应回归。未执行新的完整原生客户端端到端验收。
