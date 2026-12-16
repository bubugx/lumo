# Lumo 0.1.70 发布验收（2026-12-16）

九个官方 npm 插件已先行发布并完成公开包验收，随后提交源码、推送 `main` 和 `v0.1.70` 标签，触发 GitHub 四平台客户端构建。服务端、官网、管理后台及移动 Web 已从同一提交的独立源码快照部署上线。[GitHub Release v0.1.70](https://github.com/bubugx/lumo/releases/tag/v0.1.70) 已于北京时间 **2026 年 12 月 16 日 10:39:24** 公开发布并标记 Latest，11 个附件的字节数与 GitHub SHA-256 均已逐一核验。服务器安装包、桌面签名更新及公网下载验收亦已完成。

源码提交：[`420f6cfc5c5cb6c247d3f6c70dda5deae9c89be9`](https://github.com/bubugx/lumo/commit/420f6cfc5c5cb6c247d3f6c70dda5deae9c89be9)。Git tree：`2b50b67995552fb3775d82b0381bc35be4a2dab0`。部署：`client-0.1.70-20261216`，此前部署为 `client-0.1.69-20261215`。

本次桌面版本为 **0.1.70**，Android 为 **0.1.26 / versionCode 26**。变更包括多电脑工作区、任务关联与资源管理、Agent 历史会话导入、共享上下文与技能目录、输入组件和 Mermaid 图表、工作流助手、用量统计、存储和交互反馈。更新说明见 `docs/releases/0.1.70.json`。

| npm 包 | 新版本 | 公开包验收 |
| --- | --- | --- |
| @lumo-app/agentplay | 0.1.11 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/deploy | 0.1.8 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/figma | 0.3.13 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/git-workspace | 0.1.14 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/knowledge-studio | 0.2.7 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/office | 0.4.9 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/requirements | 0.2.9 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/team-console | 0.1.9 | latest、TGZ 字节与 SHA-512 一致 |
| @lumo-app/workflow-studio | 0.2.9 | latest、TGZ 字节与 SHA-512 一致 |

全部九个插件的实际归档均与此前 npm 版本存在内容变化，共享样式进入各插件的发布包；工作流另包含输入组件更新。发布使用已校验的固定 TGZ，不在认证期间重新打包。

服务端激活前通过 SQLite 在线备份生成 `/opt/lumo/shared/backups/lumo-20261216T010310Z.sqlite`，并通过完整性检查。容器 healthy、Nginx 配置检查通过、备份 timer 正常。官网 `/`、后台 `/admin/` 和移动 `/mobile/` 的公网 HTML 均逐字节匹配冻结源码的实际构建产物。

公网完整验收 **88 项通过**，`pluginRegistrationPending=false`、`downloadChecksSkipped=false`。包含后台登录与匿名拒绝、九个 npm 插件的目录与实际包校验、既有四平台安装包完整下载与 SHA-256、加密 WebSocket 中继、官网与移动入口以及浏览器运行检查。该轮安装包检查对应部署时仍在线的桌面 0.1.69 / Android 0.1.25，新版客户端同步后另行验收。

| 检查 | 结果 |
| --- | --- |
| 工作区检查 | 开发目录及冻结源码均通过 ESLint、Prettier、契约、架构和 TypeScript 检查 |
| 工作区测试 | 开发目录及冻结源码 `pnpm test` 均通过 |
| 桌面 Vitest | 105 个文件、700 项通过 |
| Rust 原生库 | 922 项通过、0 失败、43 项忽略 |
| 服务端 | 40 项通过，1 项 Redis 环境测试跳过 |
| AgentPlay viewer | 27 个文件、364 项通过 |
| 官网、后台、移动 Web | 冻结源码生产构建通过 |
| GitHub Verify | [49688627812](https://github.com/bubugx/lumo/actions/runs/49688627812) 成功 |
| CI 修复 Verify | [49693509480](https://github.com/bubugx/lumo/actions/runs/49693509480) 成功 |

GitHub [Client release 49688774529](https://github.com/bubugx/lumo/actions/runs/49688774529) 的 Windows、Android 构建成功，macOS 首先在证书导入阶段失败。已从本机既有加密 p12 重新同步 `APPLE_CERTIFICATE` 和密码配置，并验证证书指纹仍为 `38F6D4452869D92A93ED213543050B8DDE08BF0D`；既有应用身份与更新签名密钥未更换。macOS 重试通过证书导入后，Vite 在约 2 GiB 的 Node 堆上限处退出。

CI 修复提交 [`17a363e`](https://github.com/bubugx/lumo/commit/17a363ea3d3ecc29c36eaee31a8b8f07ceaa53a6) 将构建子进程的 Node 堆上限设为 8 GiB，并允许手动指定源码标签；发布目标使用实际检出的源码 SHA。修复后的 [Client release 49693649130](https://github.com/bubugx/lumo/actions/runs/49693649130) 使用 `ref=v0.1.70`、`source=build`、`mode=publish`，四个平台的构建与打包均成功。产品源码仍固定为 `420f6cf`，标签没有改写；发布任务的 checkout 日志同样确认实际检出该提交。

该运行的 Release 写入任务返回 `HTTP 403: Resource not accessible by integration`，日志显示集成令牌已具有 `Contents: write`；不能将整个运行记为成功。正式发布复用该运行的实际四平台归档，在本机使用既有更新公钥重新校验完整清单、安装包字节和三个桌面更新签名，再由已授权仓库账号完成发布。GitHub Release 的实际目标提交及 `v0.1.70` 标签解引用后的提交均为 `420f6cf`。未为绕过该错误扩大仓库或服务器访问权限。

首轮 CI 构建的 Android 0.1.26 APK 已先行上传到服务器，versionCode 26、实际大小及 SHA-256 均核验通过。最终四平台清单使用 `49693649130` 同一运行中统一核验的附件，后续重试仅涉及 Release 写入，未重新编译或混用首轮归档。

新版客户端下载与更新验收于北京时间 **2026/12/16 11:00:53** 完成，机器记录 `server-result.json` 为 `passed=true`。四个平台均从公网完整下载并验证字节数及 SHA-256；三个桌面更新包以既有公钥验证签名通过。0.1.38、0.1.65、0.1.66、0.1.67、0.1.68、0.1.69 的三平台更新接口均返回 0.1.70、对应签名和服务器实际文件 URL；当前 0.1.70 返回 204。最后的 API 健康检查通过。

| 官网安装包 | 版本 | 字节数 | 公网下载 SHA-256 |
| --- | --- | ---: | --- |
| macOS Apple Silicon | 0.1.70 | 23,153,839 | `c4e1774d67eb965c71580647a7a910d8d60458dfcbe922e530fa5b9936dc2624` |
| macOS Intel | 0.1.70 | 24,040,500 | `f30d797d48e643f75b4d6f2138fffbf56c4b3c51851feb493709a63ae2e0ac90` |
| Windows x64 | 0.1.70 | 17,639,270 | `7b8e06578d17f030d6343998ec6eb770809a7e94aa7e3373b6079fac6fe74482` |
| Android ARM64 | 0.1.26 | 30,561,406 | `86a2faca4eb98d19175ca7cddee359b8742ea051685ba5fa684c49ed344d1002` |

服务器提供实际安装包和桌面更新文件；GitHub Release 提供同一批已验证的安装包、更新包、独立签名和清单。既有文件保留，切换前的下载与更新清单备份位于 `/opt/lumo/shared/backups/client-0.1.70/`。

机器记录位于忽略目录 `work/release-0.1.70/`：插件归档及变更比对、公开 npm 字节验收、源码快照、部署状态与日志、88 项公网检查、静态入口内容摘要、原生测试，以及 CI 签名配置更新的非凭据回执。凭据未进入 Git、发布附件或部署归档。
