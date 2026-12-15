# Lumo 0.1.69 发布验收

服务端、官网、管理后台和移动 Web 已部署完成，87 项公网检查全部通过。桌面 0.1.69 与 Android 0.1.25 的四平台本机构建、官网安装包同步和公网更新验收均已完成。[GitHub Release v0.1.69](https://github.com/bubugx/lumo/releases/tag/v0.1.69) 于北京时间 2026 年 12 月 15 日 **09:57:08** 公开发布并标记 Latest，11 个附件的大小及 GitHub SHA-256 摘要均与本地产物匹配。

本次产品源码与 `v0.1.69` 标签固定在提交 [`9b9d3b0dd14e58c2d5b968a7bf7341a2296aef0f`](https://github.com/bubugx/lumo/commit/9b9d3b0dd14e58c2d5b968a7bf7341a2296aef0f)。主要改动包括多角色与多电脑协作、独立工作副本与成果交接、角色执行策略与资料管理、五阶段任务看板、原会话审核与返工、定时任务管理、插件使用统计，以及手机协助配对。客户端更新说明保存在 `docs/releases/0.1.69.json`；协作与任务看板的功能证据及限制另见 `collaboration-role-device-2026-12-15.md` 和 `task-board-2026-12-15.md`。

GitHub [Verify 49434639741](https://github.com/bubugx/lumo/actions/runs/49434639741) 与 [Verify 49435214111](https://github.com/bubugx/lumo/actions/runs/49435214111) 均成功。首次 [Client release 49435855381](https://github.com/bubugx/lumo/actions/runs/49435855381) 未成功完成发布：macOS 两个目标在导入证书之前解码 `APPLE_CERTIFICATE` 时失败，日志为 Base64 输入解码错误；Android 已完成 SDK、Java、Expo prebuild 和 Gradle 分发下载，在解析 Gson 依赖时遭遇 Maven Central HTTP 429。上述错误分别发生在 CI 发布凭据读取和远端依赖下载阶段，不能记为客户端源码编译失败。详细分析及日志位置记录在 `work/release-0.1.69/ci-failure-analysis.md`。

客户端使用同一冻结源码逐目标在本机重新编译。macOS ARM64、macOS Intel、Windows x64 的 0.1.69，以及 Android 0.1.25／versionCode 25 均已完成本机构建和产物暂存。macOS 沿用长期应用签名身份，公开证书指纹为 `38F6D4452869D92A93ED213543050B8DDE08BF0D`；三个桌面更新包使用既有更新公钥验证，签名绑定版本 0.1.69。既有签名密钥和应用身份未更换。Android 继续使用项目现有开发预览分发配置。

正式发布复用仓库既有 `Client release` 工作流：从 `main` 以 `workflow_dispatch` 调用 `source=archive`、`mode=publish`，汇总和验证已构建的四平台归档，未新增临时发布工作流。[发布运行 49442497802](https://github.com/bubugx/lumo/actions/runs/49442497802) 已完成且成功，源码 SHA 为 `9b9d3b0dd14e58c2d5b968a7bf7341a2296aef0f`。公开 Release 的目标提交与附注标签 `v0.1.69` 解引用后的提交均与该源码一致；标签的 [Verify 49435855443](https://github.com/bubugx/lumo/actions/runs/49435855443) 同样成功。GitHub 发布核验于北京时间 10:01:29 完成：Release 为公开状态和 Latest，11 个附件的字节数及 GitHub API 提供的 SHA-256 摘要，逐一与本地 `release-assets/` 的实际文件匹配。

部署使用 `git archive` 从上述提交导出独立源码快照，Git tree 为 `608446fb55cde0e30e54d35215d98b9af8a9f6f6`。快照内从冻结 lockfile 安装依赖，并完整执行检查、测试和生产构建，避免开发工作区后续改动进入本次部署。服务器在北京时间 2026 年 12 月 15 日 09:13:19 激活 `client-0.1.69-20261215`，此前版本为 `client-0.1.66-20261213-r2`。`/opt/lumo/current` 已切换到新目录，`lumo-api:client-0.1.69-20261215` 容器 healthy，Nginx 配置检查与 TLS 配置重载成功，备份 timer 正常。

部署激活前通过 SQLite 在线备份生成 `/opt/lumo/shared/backups/lumo-20261215T011256Z.sqlite`；插件登记前的备份 `/opt/lumo/shared/backups/lumo-20261215T010849Z.sqlite` 亦保留。官网安装包目录继续独立保存。未重置后台密码，未更换签名密钥。部署环境、私钥和密码均不进入 Git 或发布附件。

官网 `/`、管理后台 `/admin/` 和移动应用 `/mobile/` 的公网 HTML，均逐字节核对 SHA-256，与本次冻结源码的实际构建文件一致；记录为 `work/release-0.1.69/static-deployment-check.json`。移动 Web 和新 Android 0.1.25 APK 均已包含手机协助配对代码；移动 Web 先随服务部署上线，APK 随后通过独立客户端下载流程同步到官网。

公网验收于北京时间 2026 年 12 月 15 日 09:17:33 完成，直接使用 `https://lumo.org.cn`，未使用 SSH 隧道代替公网。管理员密码从既有本地私密运行文件仅读取并注入验证子进程，日志落盘前脱敏。87 项检查全部通过，`pluginRegistrationPending=false`、`downloadChecksSkipped=false`。

| 公网检查范围 | 实际结果 |
| --- | --- |
| API 与后台鉴权 | `/health` 正常；管理员 API 登录、Secure／HttpOnly Cookie、已登录 API 和匿名拒绝均通过 |
| 官方插件 | 九个目标版本登记正确；npm 元数据、实际 TGZ 下载和 SHA-512 与目录一致 |
| 现有安装包 | macOS ARM64、macOS Intel、Windows x64、Android 四平台完整下载、大小与 SHA-256 通过；不存在的下载返回 404 |
| 设备中继 | 创建真实配对，通过 Nginx 转发加密 WebSocket 数据并完成解密比对，验收后清理临时配对 |
| 官网与下载入口 | 管理入口、支持的 CLI、形象资源、下载二维码、平台选择及对应下载链接通过 |
| 后台浏览器 | 实际管理员登录成功；刷新后会话保留 |
| 移动入口 | iOS 打开 `/mobile/`，显示 Safari 添加到主屏幕说明；Android 二维码和移动应用渲染通过 |
| 浏览器运行 | 本轮检查中的页面运行错误为 0 |

上述 87 项检查中的安装包检查对应当时公网清单中的桌面 **0.1.68** 和 Android **0.1.24**，用于确认服务部署后既有下载仍可用。新客户端安装包随后独立上传至官网 `/downloads/`，现有文件保留；原清单和重定向记录在 `/opt/lumo/shared/backups/client-0.1.69/` 保留备份。

新的下载与更新验收于北京时间 2026 年 12 月 15 日 **09:48:38** 完成，`work/release-0.1.69/server-result.json` 记录 `passed=true`。四平台新安装包均从公网完整下载，字节数和 SHA-256 与已验证的本地产物一致；官网当前下载清单为三个桌面平台 0.1.69、Android 0.1.25。三个桌面更新包从公网下载后，以既有更新公钥核验签名通过。0.1.38、0.1.65、0.1.66、0.1.67、0.1.68 的各桌面平台更新接口均返回 0.1.69、对应签名与官网实际文件 URL；当前 0.1.69 返回 204。API `/health` 再次通过。

| 官网新安装包 | 版本 | 字节数 | 公网下载 SHA-256 |
| --- | --- | ---: | --- |
| macOS ARM64 | 0.1.69 | 22,153,464 | `5b029d08860b3b2941a822bd94afc92527e8445f492b55d739f2df374abfd9fc` |
| macOS Intel | 0.1.69 | 22,685,992 | `650be289b890074f2d0b7d1ab084f9a129a498168dc25cb646480afb20f04030` |
| Windows x64 | 0.1.69 | 16,272,955 | `4eb838e400c0dab0683a49eb366901b34fb64f5d9343436b5e3e137be582a7f0` |
| Android ARM64 | 0.1.25 | 29,259,605 | `d7ec5c7c31407f1f29e126dbe059f5ee0f36474833b45e3e14afcf85a6f5270d` |

官网实际安装包和更新包已上线，GitHub Release 同版本的 11 个附件也已公开发布并完成大小／SHA-256 核验。官网继续提供已验证的服务器实际文件地址，GitHub Release 提供同一批经过验证的安装包、更新包、签名和清单。

| 源码与构建检查 | 本轮结果 |
| --- | --- |
| `pnpm run check` | 开发工作区及最终冻结源码快照均通过；包含 ESLint、Prettier、工作区依赖、原生契约生成一致性和各工作区 TypeScript |
| 架构检查 | 561 个模块，0 循环、0 违规 |
| `pnpm test` | 开发工作区及最终冻结源码快照均退出 0 |
| Desktop Vitest | 102 个文件、644 项通过 |
| Server | 38 项通过，1 项 Redis 集群环境测试跳过 |
| AgentPlay viewer | 27 个文件、364 项通过 |
| 发布与部署脚本 | 31 项通过，1 项持久 macOS 签名集成检查默认跳过 |
| 插件与共享包 | 所有被工作区测试入口执行的套件均通过 |
| 移动配对逻辑 | 额外执行 `pairing-delegation.test.ts`，2 项通过 |
| 官网、后台和移动 Web | 本次冻结源码生产构建全部通过 |
| `git diff --check` | 整理提交前通过 |

主要机器记录位于 `work/release-0.1.69/`：`deploy-source.json` 保存源码 SHA、tree 与快照位置；`deploy-state.json`、`deploy.log` 保存部署状态和输出；`deployment-verification.json` 保存全部 87 项公网检查；`deployment-verification.log` 为已脱敏的验证输出；`static-deployment-check.json` 保存三个静态入口的内容摘要；`server-result.json` 保存新安装包的公网下载、签名和更新接口结果；`server/latest.json`、`server/updates.json` 保存本次官网安装包与签名更新清单；`build-state.json` 保存三个桌面平台本机构建完成状态；`release-result.json`、`latest-release-verification.json` 和 `github-final-publication-verified.json` 保存公开 Release、Latest、源码目标、成功发布运行及 11 个附件的核验结果；`check.log`、`test.log`、`mobile-test.log` 与 `validation-result.json` 保存部署前的工作区检查。冻结源码内重新执行的检查与测试保存在 `deploy.log`，不与较早工作区的重复运行相加计数。

本次服务部署、客户端构建、GitHub 发布及公网下载验收不替代两台物理电脑、实体手机或跨平台原生客户端的端到端验证。Redis 分布中继测试因缺少对应环境跳过。

临时归档分支已在发布附件核验通过后清理，公网 GitHub API 确认该分支不存在；本次没有在归档分支增加额外发布工作流。固定归档和清理回执继续保存在本地 `work/release-0.1.69/`。
