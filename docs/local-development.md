# 本机开发环境

以下命令在仓库根目录运行。

## 安装依赖

使用 [package.json](../package.json) 声明的 Node.js 和 pnpm 版本。若系统有 Corepack，运行 `corepack enable`。否则用 npm 全局安装 `packageManager` 所指定的 pnpm 版本。

运行 `pnpm install --frozen-lockfile` 安装 workspace 依赖，再执行 `cp .env.example .env` 创建本地配置。通过根目录 pnpm workspace 命令启动时，服务端首次启动会自动创建 `apps/server/.data/lumo.sqlite`，无需手工执行数据库迁移（配置中的相对路径基于服务端工作目录）。

新增需要安装脚本的依赖时，先核对它对运行或构建的用途。[已批准的构建脚本](../pnpm-workspace.yaml)

## 启动

在项目根目录的独立终端中分别执行：

```sh
pnpm run dev:server
pnpm run desktop
```

若当前终端尚未加载新安装的 Rust 工具链，先执行：

```sh
. "$HOME/.cargo/env"
```

桌面端首次启动需要下载 crates 并编译 Tauri，之后会复用缓存。

项目 `.cargo/config.toml` 将 crates.io 替换为 rsproxy 的 sparse 镜像以改善本机下载速度；需要恢复官方源时移除此文件中的 source 配置即可。

使用 `pnpm dev` 在浏览器中预览桌面界面。默认地址是 <http://127.0.0.1:1420/>，端口占用时以 Vite 打印的地址为准。使用 `pnpm desktop` 启动原生客户端，1420 被占用时桌面窗口与 Vite 会使用同一个空闲端口。可以通过 `LUMO_DESKTOP_DEV_PORT` 为原生开发指定端口。浏览器预览缺少本机 CLI、PTY 和文件写入能力。

其他入口可按需启动：

| 命令 | 地址 | 用途 |
| --- | --- | --- |
| `pnpm run dev:server` | <http://127.0.0.1:4545/health> | API 与 SQLite |
| `pnpm run dev:web` | <http://127.0.0.1:1430/> | 官网与插件市场 |
| `pnpm run dev:admin` | <http://127.0.0.1:1431/> | 管理后台 |
| `EXPO_PUBLIC_LUMO_API=http://127.0.0.1:4545 pnpm run dev:mobile` | <http://localhost:8081/> | 移动端 Web 预览 |

`pnpm run dev:all` 同时启动服务端、官网、后台与移动端，桌面应用另行启动。停止服务时，在对应终端按 Ctrl+C。

管理员账户不是项目运行的前提。如需使用后台，在 `.env` 中配置 `LUMO_ADMIN_EMAIL` 和至少 12 位的 `LUMO_ADMIN_PASSWORD`，重启服务端后自动创建。Agent 任务需要已安装并登录的 Agent CLI，或在应用内配置模型。

## 验证

```sh
pnpm run check
pnpm test
pnpm run build
curl http://127.0.0.1:4545/health
```

本机初始化时，以上 JavaScript/TypeScript 检查、测试及所有 workspace 生产构建均已通过；四个 Web 入口已通过浏览器运行验证。Rust/Tauri 开发构建也已成功完成，`apps/desktop/src-tauri/target/debug/lumo` 已实际启动。

Android 本机工具链也已准备完成，ARM64 release APK 已成功构建并通过 APK 签名、包名、最低系统版本及原生架构检查。需要重新构建时运行 `LUMO_GRADLE_MIRRORS=1 pnpm run mobile:android`；产物为 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`，使用开发预览签名。完整 Xcode 和 Apple 分发签名尚未配置，不能在当前环境生成可安装的 iOS IPA。工具路径与发布流程见 [服务器维护说明](server-operations.md)。
