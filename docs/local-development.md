# 本机开发环境

以下命令在仓库根目录运行。

## 安装依赖

使用 Node.js 22.13 或更新版本，以及 pnpm 10.33.0。工作区支持的版本范围见 [package.json](../package.json)。若系统有 Corepack，运行 `corepack enable`。否则可用 `npm install -g pnpm@10.33.0` 安装项目指定版本。

运行 `pnpm install --frozen-lockfile` 安装 workspace 依赖。首次配置时执行 `cp .env.example .env`，PowerShell 使用 `Copy-Item .env.example .env`。使用示例配置时，服务端首次启动会自动创建 `apps/server/.data/lumo.sqlite`，相对路径基于服务端工作目录。

新增需要安装脚本的依赖时，先核对它对运行或构建的用途。[已批准的构建脚本](../pnpm-workspace.yaml)

## 启动

从仓库根目录启动 API，默认监听 `4545`。

```sh
pnpm run dev:server
```

启动原生桌面前，准备稳定版 Rust 及对应平台的 Tauri 2 依赖。macOS 需要 Xcode Command Line Tools。Windows 需要 Visual Studio C++ Build Tools 和 WebView2 Runtime。[Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)

从仓库根目录的第二个终端启动桌面。

```sh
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

如需使用管理后台，在 `.env` 中配置 `LUMO_ADMIN_EMAIL` 和至少 12 位的 `LUMO_ADMIN_PASSWORD`，重启服务端后自动创建管理员。桌面启动后，在「设置 → Agents → 本地 Agent」检测或安装 CLI，再按对应 Agent 的要求登录或配置模型。远端 A2A 在同一页面的「A2A Agent」中配置。[使用指南](user-guide.md#安装与连接-agent)

## 验证

```sh
pnpm run check
pnpm test
pnpm run build
curl http://127.0.0.1:4545/health
```

修改桌面启动引导后，可运行 `node scripts/verify-onboarding-ui.mjs`。脚本使用本机 Google Chrome，检查首次打开、设置中的重开入口、导入页和不同窗口尺寸。

构建 Android 开发预览包可运行 `pnpm run mobile:android`。需要 Maven 镜像时加上 `LUMO_GRADLE_MIRRORS=1`。开发签名的 APK 默认产出在 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`。iOS 原生开发需要完整 Xcode 和对应签名。[移动端构建与联调](mobile.md#运行与打包) · [发布与部署说明](server-operations.md)
