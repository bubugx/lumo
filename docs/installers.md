# 安装包设计与构建

Lumo 的安装界面采用与客户端一致的白色、浅灰和柔和紫色。macOS 保留原生拖拽安装。Windows 使用 NSIS 原生安装向导。安装资源只参与打包。

从 `0.4.0-beta` 开始，macOS、Windows 和 Linux 桌面包都随附 `lumo` 命令行。安装后用 `lumo --version`、`lumo host --help` 和 `lumo connect --help` 检查入口。[安装与 CLI 指南](user-guide.md#headless-host-与命令行) · [Beta 下载](https://lumo.org.cn/download?channel=beta)

## macOS

官网下载提供包含 `Lumo.app` 的 ZIP。解压并将应用移入「应用程序」，打开一次后新开终端，安装过程会注册 `~/.local/bin/lumo`。下文的 DMG 构建也使用同一个应用包及命令入口。

DMG 窗口内容区域为 640 × 360，只有小号 Lumo 品牌、Lumo 应用、指向「应用程序」的箭头和一行拖拽提示。两个图标是真实的 `.app` 和 `/Applications` 链接，不是背景上画出的按钮。首次打开被拦截的详细说明保留在官网下载页，安装窗口不放长说明。

`apps/desktop/src-tauri/installer/layout.json` 定义内容尺寸、Finder 窗口、原生图标坐标及字号；打包脚本将其写入 `.DS_Store`。背景使用含 1× / 2× 图层的 TIFF，在 Retina 屏幕上保持清晰。工具栏、侧栏、路径栏和状态栏隐藏，图标采用固定位置，避免 Finder 按名称重新排序。

```sh
# 先按 docs/client-updates.md 设置 TAURI_SIGNING_PRIVATE_KEY 及密码。
pnpm run installer:mac
# 已构建原生二进制时，可只重新打包：
node scripts/desktop.mjs bundle --bundles app,dmg
```

产物位于 `apps/desktop/src-tauri/target/release/bundle/dmg/Lumo_<版本>_<架构>.dmg`。macOS 默认构建和显式的 `--bundles dmg` / `app,dmg` 均接入此流程；`--bundles app` 只生成应用和 updater 专用包。跨架构使用 Tauri 的 `--target` 参数，需要对应 Rust 目标与构建环境。

为了避免 Finder 的自动化权限弹窗和 CI 跳过样式，脚本通过 `hdiutil` 创建临时 HFS+ 镜像、复制已签名应用，再用 `ds-store` / `mac-alias` 写入原生 Finder 元数据，最后生成只读压缩 DMG 并校验。仅处理临时卷，不写入用户 `/Applications` 或 `~/.lumo`。临时卷在失败时也会卸载；压缩和校验成功才替换输出文件。

首次构建安装镜像时，脚本会在项目 `.tools/installer-python` 建立 Python 虚拟环境，并安装 `scripts/installer-requirements.txt` 中固定版本的两个构建依赖；需要 Python 3.8+ 与网络。它们不随应用分发。已准备环境时可以离线打包；也可通过 `LUMO_INSTALLER_PYTHON` 指定已安装这些依赖的 Python。

当前预览配置使用 `signingIdentity: "-"` 对完整应用进行 ad-hoc 签名，以封装资源完整性；这不属于 Apple Developer 签名或公证。正式发行可使用 `APPLE_SIGNING_IDENTITY` 覆盖，并按 Tauri 配置 Apple 签名与公证。更新包签名是另一套机制，详情见 [客户端更新](client-updates.md)。DMG 用于首次安装，应用内自动更新继续使用 `.app.tar.gz` + `.sig`。

## 设计素材

- `apps/desktop/src-tauri/installer/design.html`：简洁安装背景与 Windows 品牌图的源设计。
- `background.png` / `background@2x.png`：普通与 Retina 尺寸的背景。
- `background-retina.tiff`：Finder 实际使用的双分辨率背景。
- `nsis-header.bmp` / `nsis-side.bmp`：Windows 向导的 24-bit BMP 品牌资源。

修改设计后运行 `pnpm run installer:assets`。此命令使用开发依赖 Playwright 和 pngjs；macOS 优先使用已安装的 Chrome，也可通过 `LUMO_CHROME_PATH` 指定浏览器；其他环境可先运行 `pnpm exec playwright install chromium`。Retina TIFF 合成使用 macOS 的 `sips` / `tiffutil`，最终 macOS 安装背景应在 Mac 上重新生成。

## Windows

`tauri.windows.conf.json` 设置 NSIS 为 Windows 安装目标，接入同一套 Lumo 图标、纯白头图和带形象的浅色侧图，默认跟随系统使用简体中文或英文。采用当前用户安装，避免不必要的管理员权限；更新仍沿用官方 updater 的被动覆盖安装。

安装器把安装目录中的 `cli\lumo.exe` 注册到当前用户的 PATH。新开 PowerShell 或命令提示符后，用 `where.exe lumo` 确认实际路径。发布流水线在 Windows runner 上静默安装 EXE 并实跑注册后的 CLI。[客户端发布流水线](client-release-pipeline.md)

## Linux

x86-64 和 ARM64 分别提供桌面 AppImage，以及独立 Server 的 DEB 和 tar.gz。给 AppImage 添加执行权限后，可用 `./FILE.AppImage host --help` 等子命令。也可以用 `install -D -m 755 ./FILE.AppImage ~/.local/bin/lumo` 将它作为终端命令使用。DEB 安装到 `/usr/bin/lumo` 并提供 systemd 用户服务。[Linux Server 安装与使用](headless-host-linux.md)
