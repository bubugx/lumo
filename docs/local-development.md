# 本机开发环境

项目目录：`/path/to/Lumo`。

依赖安装与更新统一使用 [pnpm 工作区](dependency-management.md)。本机已安装 pnpm workspace 依赖，并从 `.env.example` 创建 `.env`。通过根目录 pnpm workspace 命令启动时，服务端首次启动会自动创建 `apps/server/.data/lumo.sqlite`，无需手工执行数据库迁移（配置中的相对路径基于服务端工作目录）。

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

仅在浏览器预览桌面界面时使用 `pnpm run dev`，地址为 <http://127.0.0.1:1420/>。它与 `pnpm run desktop` 共用端口，不要同时运行；浏览器预览不具备本机 CLI、PTY 和文件写入能力。

其他入口可按需启动：

| 命令 | 地址 | 用途 |
| --- | --- | --- |
| `pnpm run dev:server` | <http://127.0.0.1:4545/health> | API 与 SQLite |
| `pnpm run dev:web` | <http://127.0.0.1:1430/> | 官网与插件市场 |
| `pnpm run dev:admin` | <http://127.0.0.1:1431/> | 管理后台 |
| `pnpm run dev:mobile` | <http://localhost:8081/> | 移动端 Web 预览 |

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
