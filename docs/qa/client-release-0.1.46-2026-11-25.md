# 客户端 0.1.46 与协作插件发布验收（2026-11-25）

本次发布对应协作派工、规划标签、普通会话 `@team`、大历史保存与读取、空白等待和消息排队修复。源提交为 `06264185465b41ecb3fc89ee4de782e9fe5a21b2`；构建时受 Git 跟踪的工作区干净。

客户端、服务器、自动更新和两个协作插件已发布并完成公网验收。服务器启用 `/opt/lumo/releases/client-0.1.46-20261125`，最终证据为 `work/deploy/release-0.1.46/result.json`（`passed: true`）。

## 本次版本

- 桌面客户端：0.1.46，macOS Apple Silicon、macOS Intel、Windows x64。
- 协作办公室：`@lumo-app/office@0.4.2`。
- 团队执行台：`@lumo-app/team-console@0.1.1`。
- 其余五个官方插件经核验复用现有不可变版本。
- Android APK 保持 0.1.16，官网、管理台和移动网页随服务器构建更新。

## 安装包

| 平台 | 安装包 | 字节 | SHA-256 |
|---|---|---:|---|
| mac-arm64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.46-mac-arm64-8690a6a0c904.zip) | 19222803 | `8690a6a0c9046517956dd8eef275f479659e2bad96e34c9e66d0fe36c588116e` |
| mac-x64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.46-mac-x64-6ce9bbe11103.zip) | 19650946 | `6ce9bbe111031020e444cb3bf09f834538b26346da3e82f9250c66fc520dfd02` |
| windows-x64 | [下载](https://lumo.org.cn/downloads/Lumo-0.1.46-windows-x64-8f195b2e1836.exe) | 13650381 | `8f195b2e18360c3c271b36f8c052e8fa55c31c624f07f933a429cfa3a7f43ca9` |

## 已完成的实现验证

本次重新执行全工作区 `pnpm check`、`pnpm test`，桌面 73 个文件、460 项测试通过，服务器 33 项通过、1 项跳过。此前修复验收还包括 Rust 724 项通过、39 项忽略、原生 macOS / WebKit 的三种规划格式真实调度，以及真实 Codex 的 4 角色、6 任务、独立 QA 与文件交付。

长历史受控案例包含约 185 MB 原文，验证按需完整读取；126 秒持续保存无额外前端重载，消息队列在 1 ms 内可见。这些是对应受控任务的结果，不构成对所有第三方模型耗时或所有运行环境的保证。完整边界和证据见 [协作回归验收](team-regressions-2026-11-25.md)。

## 插件不可变版本复用

重打包后，AgentPlay 与需求空间只有 `package.json` 对象字段顺序变化；逐文件核验确认 JSON 语义相同，其他所有文件的内容、文件类型和权限一致。为保留已发布版本的原始完整性，最终清单复用 npm 已公开的原始 tgz。原始重打包文件保存在 `repacked-sources/`，核验结果为 `existing-packages-verification.json`。没有覆盖已有 npm 版本，也没有为这些格式差异新增插件版本。

## 发布证据

本轮证据目录为 `work/deploy/release-0.1.46/`，包含构建日志、服务部署日志、数据库备份位置、npm 发布回执及公开包核验。最终安装包、签名、公网下载、升级路径、插件目录和验收数量已汇总到该目录的 `result.json`。


## 最终公网验收

- 服务器 65 项检查通过，包括 HTTPS 健康、管理员登录与会话保持、匿名管理接口拒绝、加密 WebSocket 中继、官网、管理台、移动网页、下载链接和新插件目录。该阶段复用下述独立客户端下载核验，未重复下载大文件。
- 安装包与自动更新 30 项检查通过：重新下载全部公开安装包（含既有 Android）和三个签名更新包，核对实际字节与 SHA-256，验证 feed 与本地签名产物一致，当前版本返回 204，三个公网页面无运行时错误。
- 12 项升级路径检查通过：三个桌面目标从 0.1.38、0.1.44、0.1.45 均检测到 0.1.46；0.1.46 查询均返回 204。
- 七个插件的公开 npm 版本、latest 标签、完整性、清单和原始载荷一致。公网市场逐一显示正确版本与 npm 链接，团队执行台搜索正常，无页面运行时错误。
- 最终公网 latest.json、updates.json 与本轮本地清单完全一致。API 容器健康、Nginx 校验通过；保留旧发布目录和发布前数据库备份 `/opt/lumo/shared/backups/lumo-20261125T011022Z.sqlite`。

服务器报告为 `deployment-verification.json`，客户端下载为 `public-client-release-result.json`，升级路径为 `upgrade-paths.json`，插件公开与页面报告为 `npm-public-verification.json`、`catalog-verification.json`。

## 签名边界

三个自动更新目标均使用现有 Ed25519 更新密钥，验证文件内容、签名版本及篡改拒绝。已检查 0.1.38、0.1.44、0.1.45 和 0.1.46 的 Apple Silicon 客户端嵌入相同更新公钥。macOS 使用现有 ad hoc 应用签名并通过 codesign 验证，本次未进行 Apple 公证；Windows 安装包未附加 Authenticode 证书签名。自动更新签名与系统发行者证书是不同的校验机制。
