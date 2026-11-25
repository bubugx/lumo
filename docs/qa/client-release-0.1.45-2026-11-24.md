# 客户端 0.1.45 与官方插件发布验收（2026-11-24）

客户端、服务器与全部 7 个官方插件已发布，公网验收通过。发布内容基于提交 `7136815`，另包含本次版本调整及团队执行台的服务器官方登记修正。

## 客户端与服务器

- 客户端预览版：0.1.45；macOS Apple Silicon、macOS Intel、Windows x64。
- 服务地址：https://lumo.org.cn；服务器发布目录：`/opt/lumo/releases/client-0.1.45-20261124-final`。
- Docker API 健康、Nginx 配置校验通过，已保留旧服务发布目录及发布前数据库备份。
- Android 下载包仍为 0.1.16；移动网页随服务器更新。

| 平台 | 安装包 | 字节 | SHA-256 |
|---|---|---:|---|
| mac-arm64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.45-mac-arm64-f5d1e7034d11.zip) | 19181957 | `f5d1e7034d11841ade80b74cdc177d1d948222a7bb79dc4f2064e759d59b0017` |
| mac-x64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.45-mac-x64-cea9a67b45a5.zip) | 19608923 | `cea9a67b45a5d7c2eb3efc556a58727842868b6a4155a15e352943da3999b4b2` |
| windows-x64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.45-windows-x64-658c58e13a46.exe) | 13601420 | `658c58e13a46c87f1dcdadecc1eca3f631e6fcd04a8caa9de5ec83548cfbf608` |

## 插件

所有新版本均发布为不可变 npm 包。已重新下载每个公网包，校验 npm latest 标签、SHA-512、清单、发布者元数据以及与本地打包内容完全相同的 TAR 载荷；之后才登记服务器目录。公网目录中的版本、清单、tarball 和完整性信息与这批已验证的 npm 包一致。

| 插件 | npm 包 | 版本 |
|---|---|---|
| AgentPlay | [@lumo-app/agentplay](https://www.npmjs.com/package/@lumo-app/agentplay) | 0.1.5 |
| 部署空间 | [@lumo-app/deploy](https://www.npmjs.com/package/@lumo-app/deploy) | 0.1.2 |
| 设计稿 | [@lumo-app/figma](https://www.npmjs.com/package/@lumo-app/figma) | 0.3.5 |
| 知识空间 | [@lumo-app/knowledge-studio](https://www.npmjs.com/package/@lumo-app/knowledge-studio) | 0.2.2 |
| 协作办公室 | [@lumo-app/office](https://www.npmjs.com/package/@lumo-app/office) | 0.4.1 |
| 需求空间 | [@lumo-app/requirements](https://www.npmjs.com/package/@lumo-app/requirements) | 0.2.2 |
| 团队执行台 | [@lumo-app/team-console](https://www.npmjs.com/package/@lumo-app/team-console) | 0.1.0 |

团队执行台最低客户端版本为 0.1.45，仅申请 `session.read` 权限。已补充服务器官方插件登记名单，并通过团队执行台的 npm 载荷校验、发布者归属、幂等登记及不可覆盖发布集成测试。

## 验证结果

- 全项目 `pnpm check`、`pnpm test` 通过；桌面端 72 文件、452 项测试，服务器 34 项测试。官方插件登记集成测试覆盖 7 个插件；协作办公室 27 项测试通过。
- 三个平台客户端生产构建通过；macOS 应用 codesign 校验通过。更新包不可变内容、Ed25519 签名、签名版本以及篡改拒绝校验通过，旧版与当前版嵌入的更新公钥一致。
- 服务器公网验收 68 项通过，包括管理员登录、安全 Cookie、匿名管理接口拒绝访问、加密 WebSocket 中继、官网、管理台、移动网页及浏览器无运行时错误。此阶段验证既有插件目录，新插件随后另行验证。
- 新客户端下载与自动更新公网验收 30 项通过：重新下载安装包和签名更新包，校验实际大小与 SHA-256，检查更新 feed 与签名产物一致，三个公网页面均无运行时错误。
- 15 项升级路径校验通过：三个目标从 0.1.38、0.1.42、0.1.43、0.1.44 均能检测到 0.1.45；当前 0.1.45 查询均返回 204。
- 新插件登记后，市场页面逐一显示 7 个正确版本和 npm 链接，团队执行台搜索正常，页面无运行时错误。

## 证据

完整证据位于 `work/deploy/release-0.1.45/`：

- `result.json`、`latest.json`、`updates.json`、`release-notes.json`。
- `deployment-verification.json`、`public-client-release-result.json`、`signature-verification.json`、`upgrade-paths.json`。
- `plugins/packages.json`、`npm-publication-receipts.json`、`npm-public-verification.json`、`catalog-verification.json`。
- `deploy-final.log`、`register-plugins.log`、`server-status.txt`、市场页面截图及发布验证日志。

协作功能与长任务场景的实现验收见 [团队协作验收](team-operations-2026-11-23.md)。
