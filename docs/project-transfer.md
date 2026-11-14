# 项目迁移与依赖重装

本源码包包含桌面端、Node.js 服务端、官网、管理后台、移动端、共享包、插件源码、文档、测试、原始模型与安装设计资源。保留根目录 `pnpm-lock.yaml` 和桌面 `Cargo.lock`，使用锁文件恢复依赖。

安装好的依赖和工具链不能跨系统直接复用。源码包不包含 `node_modules/`、`.tools/`、Rust `target/`、`dist/`、Gradle 缓存、Expo 生成的 `android/` / `ios/` 工程、测试临时 `work/`、下载包和本机运行数据。它不是安装了依赖的离线开发环境，首次恢复需要联网下载依赖。Git 本机元数据不放入源码压缩包。

## 通用环境

安装 Node.js 22.13+ 与 pnpm 10.33.0（安装包管理器的步骤见 [依赖管理](dependency-management.md)），解压后在 `Lumo` 目录执行：

```sh
pnpm install --frozen-lockfile
```

如需环境配置，macOS / Linux 使用 `cp .env.example .env`，Windows PowerShell 使用 `Copy-Item .env.example .env`，然后根据目标机器修改服务地址等设置。源码包仅包含模板，不包含原机器的账号、私钥、数据库或聊天记录。现有部署没有迁移为 MySQL，当前服务仍使用 SQLite。

## 服务端、官网与管理后台

```sh
pnpm run dev:server
pnpm run dev:web
pnpm run dev:admin
```

服务端是 **Node.js + Fastify**，入口 `apps/server/src/index.mjs`，不需要 Python。只开发服务端可以在根目录安装该工作区：

```sh
pnpm --filter @lumo/server... install --frozen-lockfile --config.node-linker=isolated
pnpm --filter @lumo/server run test
pnpm --filter @lumo/server run start
```

默认服务地址是 `http://127.0.0.1:4545`，官网端口 1430，管理后台端口 1431。管理账号需要按 `.env.example` 配置后创建，没有默认生产密码。发布部署、数据库目录和数据保留策略见 [部署说明](platform-deployment.md)。

官网的客户端下载清单与安装包是本地发布产物，不包含在源码中。重新构建客户端后按 [部署说明](platform-deployment.md) 中的 `web:release` 流程生成；未暂存发布包时下载页会显示暂无可用版本。

## 桌面端

另行安装 Rust 稳定版及对应系统的 [Tauri 2 开发依赖](https://v2.tauri.app/start/prerequisites/)。macOS 需要 Xcode Command Line Tools，Windows 需要 Microsoft C++ Build Tools 与 WebView2，Linux 需要相应的 WebKitGTK 等开发库。

```sh
pnpm run desktop
```

Agent CLI 需要在目标机器另外安装、登录或配置。已有 GLB / PNG / 图标可直接使用，无需重新生成形象。只有重新建模才需要 Blender 及其内置 Python。

macOS DMG 构建另需 Python 3.8+，仅用于生成 Finder 布局；`pnpm run installer:mac` 会准备项目内构建虚拟环境。构建应用和自动更新包需要重新配置仓库外的签名密钥，源码包不携带旧私钥。详见 [安装包构建](installers.md) 和 [客户端更新](client-updates.md)。

## 移动端

```sh
pnpm run dev:mobile
```

Android 原生构建需要 JDK 17 与 Android SDK，设置 `JAVA_HOME` 和 `ANDROID_HOME` 后运行 `pnpm run mobile:android`；脚本会重新生成 Android 工程并下载构建依赖。iOS 原生构建需要 macOS、完整 Xcode 和相应签名环境。配置源为 `apps/mobile/app.json` 和 `apps/mobile/plugins/`，详见 [移动端说明](mobile.md)。

## 验证

完整安装项目依赖后执行：

```sh
pnpm run check
pnpm test
```

Rust 桌面集成测试还使用 Python 3 测试夹具；它不属于服务端依赖。知识库 Embedding 权重不放在源码或客户端包中，安装后通过应用准备模型；未准备时使用全文检索。

若需迁移真实服务数据库或桌面用户数据，应另外做受控备份。此源码包不包含这些本机数据。
