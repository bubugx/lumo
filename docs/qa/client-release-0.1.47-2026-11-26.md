# 客户端 0.1.47 与插件发布验收

客户端三个桌面平台、服务器、自动更新和配套五个插件已发布，公网验收通过。发布从 11 月 25 日开始，11 月 26 日完成公开核验；服务器发布标识沿用 client-0.1.47-20261125。源提交为 `311b84cbe59f5386b1fce6ed727a17a75b8a0345`，构建时工作区干净。

## 发布内容

会话新增真实插件成果入口，可打开指定需求最新正文和讨论、原始 Design 项目、部署任务及其日志；执行台和协作办公室也能直达原始记录。修复流式 Markdown 表格的普通文本尾部闪现、内容高度回缩、列宽变化及自动滚动跟随失效。

| 平台 | 安装包 | 字节 | SHA-256 |
|---|---|---:|---|
| mac-arm64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.47-mac-arm64-dc5f84da3e58.zip) | 19245344 | `dc5f84da3e58b86e8dc096b1289c90c5cc7e6b92d07042d5c7c30d8c3db52316` |
| mac-x64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.47-mac-x64-75e1c987e609.zip) | 19675339 | `75e1c987e6090bf131f3dd63d80a4c35fa03343ec5584850b92afc989bf52e63` |
| windows-x64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.47-windows-x64-e1589fb89905.exe) | 13664398 | `e1589fb899055d3a0bcf433a8c9bab5926075a068dcfd6d2165d1042133bf807` |

Android 保持 0.1.16；官网、管理台和移动网页随服务构建更新。

## 插件

| 插件 | 版本 | npm 包 |
|---|---|---|
| lumo.agentplay | 0.1.5 | [@lumo-app/agentplay](https://www.npmjs.com/package/@lumo-app/agentplay) |
| lumo.deploy | 0.1.3 | [@lumo-app/deploy](https://www.npmjs.com/package/@lumo-app/deploy) |
| lumo.figma | 0.3.6 | [@lumo-app/figma](https://www.npmjs.com/package/@lumo-app/figma) |
| lumo.knowledge-studio | 0.2.2 | [@lumo-app/knowledge-studio](https://www.npmjs.com/package/@lumo-app/knowledge-studio) |
| lumo.office | 0.4.3 | [@lumo-app/office](https://www.npmjs.com/package/@lumo-app/office) |
| lumo.requirements | 0.2.3 | [@lumo-app/requirements](https://www.npmjs.com/package/@lumo-app/requirements) |
| lumo.team-console | 0.1.2 | [@lumo-app/team-console](https://www.npmjs.com/package/@lumo-app/team-console) |

五个新版本为 deploy 0.1.3、figma 0.3.6、office 0.4.3、requirements 0.2.3、team-console 0.1.2，最低客户端均为 0.1.47。需求、设计和部署插件声明 resourceNavigation 精确定位能力。客户端与配套插件需一起更新。AgentPlay 与知识空间复用已发布的不可变版本；重打包只有 package.json 键顺序差异，逐文件及 JSON 语义核验后采用 npm 原始包，不覆盖已有版本。

## 验证结果

- 发布流程重新执行全工作区 pnpm check、pnpm test；桌面 74 个文件、466 项测试通过。实现阶段 Rust 725 项通过、40 项忽略。
- 三个平台生产构建成功；macOS codesign 校验通过。三个更新目标的不可变字节、Ed25519 签名、签名版本及篡改拒绝检查通过。0.1.38、0.1.45、0.1.46、0.1.47 的 Apple Silicon 包内更新公钥一致。macOS 保持既有 ad hoc 签名，未进行 Apple 公证；Windows 安装包未增加 Authenticode 证书签名。
- 服务器公网 65 项检查通过，包括管理员认证、安全 Cookie、匿名管理接口拒绝、加密 WebSocket 中继、官网、管理台、移动网页、插件目录和实际下载入口。此阶段不重复下载大文件，由下面独立验收覆盖。
- 客户端公网 30 项检查通过：重新下载全部安装包（含既有 Android）及三个签名更新包，核对真实大小和 SHA-256，验证更新 feed 与签名产物一致，三个公网页面无运行时错误。
- 12 项升级路径检查通过：三个平台从 0.1.38、0.1.45、0.1.46 均能检测到 0.1.47；当前 0.1.47 均返回 204。
- 七个官方 npm 包的公开版本、latest、SHA-512、包内清单和实际 TAR 载荷全部验证。公网市场逐一显示正确版本和 npm 链接，团队执行台搜索正常，无页面运行时错误。
- 公网 latest.json、updates.json 与本轮最终本地清单一致。服务器 `/opt/lumo/releases/client-0.1.47-20261125` 健康，Nginx 配置通过；保留旧发布目录及数据库备份 `/opt/lumo/shared/backups/lumo-20261125T151637Z.sqlite`。

本次修复的真实 Rust/SQLite 插件导航、Chrome 对照以及 macOS Tauri/WKWebView 的 147 帧流式布局验收见 [实现验收](session-deliveries-and-streaming-2026-11-25.md)。

## 证据

完整证据位于 `work/deploy/release-0.1.47/`。`result.json` 为 passed: true，另包含最终 latest.json、updates.json、签名报告、嵌入公钥兼容报告、npm 回执和公开包核验、插件市场截图、服务器公网报告、客户端下载报告、升级路径、部署日志和服务器状态。
