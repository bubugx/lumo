# 单机发布与维护

首次私有部署见 [私有部署指南](self-hosting.md)。实际部署目标保存在被 Git 忽略的 `deploy/.env.local`，本文使用文档保留地址 `203.0.113.10` 举例。官网、后台、移动 Web、API、客户端安装包及 SQLite 位于这台服务器。插件包统一由公开 npm 仓库托管，客户端直接从 npm 下载。

2026-11-01 已完成公网端口放行与 Let's Encrypt IP 证书签发，HTTP 自动跳转到 HTTPS；`lumo-certbot.timer` 每日两次检查续期。Windows x64、macOS ARM64 / x64、Android ARM64 预览安装包均已上传。iOS 按当前交付方案使用 `/mobile/` 网页版，下载页提供直接打开、扫码入口及 Safari「添加到主屏幕」说明。

知识空间插件已发布至 npm：[`@lumo-app/knowledge-studio`](https://www.npmjs.com/package/@lumo-app/knowledge-studio)，当前版本 `0.1.3`。组织 `lumo-app` 由 `chensir725` 管理。后续发布执行 `pnpm run plugin:publish`，npm 可能要求在浏览器中单独完成发布验证；不要将登录凭证或验证码写入自动化脚本。

2026-11-03 已发布桌面 0.1.13、Android 0.1.9，以及纯 JavaScript 的 [`@lumo-app/agentplay@0.1.1`](https://www.npmjs.com/package/@lumo-app/agentplay/v/0.1.1)。后台插件目录与三平台签名更新均已同步；当前部署为 `20261103T142024622Z`。44 项公网检查和原生更新下载通过，详见 [发布记录](qa/release-2026-11-03.md)。

2026-11-04 已为 `lumo.org.cn` / `www.lumo.org.cn` 上线免费 Let’s Encrypt 域名证书，域名证书与原 IP 证书以独立 SNI 虚拟主机共存。官网和管理台使用同源 API，HTTP 跳转 HTTPS，严格证书与浏览器检查通过。新增 `deploy/configure-domain-tls.sh`；`configure-tls.sh` 在域名证书存在时保留域名配置。当前域名证书有效至 2027-02-02，续期 timer 已启用；staging 续期演练遇到 CA 查询 CAA/A 超时，尚待重试验收。客户端 0.1.14 与设计稿插件 0.1.0 仅本地安装测试，未推进公开下载版本。

## 目录与入口

2026-11-05 已部署官网、管理台、移动 Web 与 API 至 `20261104T165233478Z`，发布桌面 0.1.14 三平台安装包和签名更新。本机已安装同一正式 ARM64 构建。官网 `/connect` 为扫码和移动下载专页，`/mobile/` 为移动应用本体。完整验收及 npm 发布状态见 [0.1.14 发布记录](qa/release-2026-11-05.md)。域名证书当前有效；续期 timer 正常，staging 演练仍有外部 DNS 验证错误，不能记为通过。

| 路径 | 用途 |
| --- | --- |
| `https://lumo.org.cn/` | 官网（`www.lumo.org.cn` 同样可用，原 IP 入口保留） |
| `/admin/` | 管理后台，账号由私密部署配置指定 |
| `/console` | 发布者控制台 |
| `/download` | 桌面、移动安装包和手机二维码 |
| `/mobile/` | 移动 Web，需与在线桌面配对 |
| `/health` | API 健康检查 |
| `/v1/relay` | WebSocket 加密中继 |
| `/opt/lumo/releases/<版本>` | 每次部署的代码、静态构建和 Compose 文件 |
| `/opt/lumo/current` | 当前部署的符号链接 |
| `/opt/lumo/shared/runtime.env` | 服务器私密运行环境，权限 0600 |
| `/opt/lumo/shared/data/lumo.sqlite` | 持久业务数据库，包含反馈图片 |
| `/opt/lumo/shared/downloads/` | 客户端安装包、摘要及公开下载清单 |
| `/opt/lumo/shared/backups/` | SQLite 一致性备份，权限 0600 |

公网须在腾讯云安全组/轻量防火墙放行 TCP 80 和 443。系统本机 Nginx 返回 200 不代表云防火墙已经放行。HTTPS 使用 Let's Encrypt 的 IP 地址短期证书；`deploy/configure-tls.sh` 签发证书，systemd 每日两次检查续期。80 必须持续可用于 HTTP-01 验证。尚未取得证书时，客户端不会接受公网 HTTP；不要将其改成 HTTP 绕过证书要求。

## 环境初始化

服务器需安装 Docker Engine、Compose、Nginx、Python 3 和 Certbot 5.9+（本机使用 `/opt/lumo/certbot` venv）。保留系统 SSH，不修改现有云安全组规则。第一次通过安全终端创建 `/opt/lumo/shared/runtime.env`：

```dotenv
NODE_ENV=production
LUMO_SERVER_HOST=0.0.0.0
PORT=4545
LUMO_SERVER_DB=/data/lumo.sqlite
LUMO_SERVER_SECRET=<独立生成的随机密钥>
LUMO_WEB_ORIGINS=https://203.0.113.10
LUMO_ADMIN_EMAIL=admin@example.com
LUMO_ADMIN_PASSWORD=<首次初始化密码，至少12字符>
```

首次健康启动后，激活脚本移除运行环境文件中的管理员初始密码；数据库保留 scrypt 散列。不要将 SSH 密码、管理员密码、更新私钥、Apple 证书或 Android 正式签名放入源码。Docker API 仅绑定 `127.0.0.1:4545`，由 Nginx 代理。

## 执行部署

在有 Node 22.13+ 的构建机安装依赖并设置部署 SSH 认证后：

```sh
pnpm install --frozen-lockfile
cp deploy/.env.local.example deploy/.env.local
chmod 600 deploy/.env.local
# 编辑本机配置中的 SSH 目标、公开入口、TLS IP/域名及管理员标识
pnpm run deploy
```

部署前先登录 npm 并执行 `pnpm run plugin:publish`。账号必须拥有插件包名的发布权限；`plugins/knowledge-studio/package.json` 的 `lumo.publisherId` 必须匹配服务器管理员的发布者 ID。若更换 npm scope，请同步修改包名与 workspace 脚本。

部署入口自动加载本机配置，已导出的环境变量优先；真实主机和管理员信息不进入源码或部署压缩包。仅将必要的非凭据配置写入服务器的 `/opt/lumo/shared/deploy.env`（0600）；服务密钥继续留在 `runtime.env`。详见 [部署配置](../deploy/README.md)。

`scripts/deploy.mjs` 首先确认对应版本已公开发布到 npm，随后执行检查、测试、生产构建、上传、容器构建、健康检查、官方插件登记和静态版本切换。登记会从 npm 下载实际 tgz 并核对 SHA-512、清单及发布者；npm 包缺失时部署失败。新 npm 版本登记成功后会撤下旧的服务器托管版本。官网、后台和移动 Web 生产构建使用同源 API，后台基础路径为 `/admin/`。设备中继地址由桌面二维码提供。`LUMO_SSH_CONTROL` 可指定已认证的 OpenSSH ControlMaster socket。

国内服务器使用 `docker.m.daocloud.io/library/node:22-bookworm-slim` 下载官方 Node 镜像；可通过 `NODE_IMAGE` 覆盖镜像源。可重复部署复用 Docker 缓存与持久数据库。安装包由独立的发布流程上传，不随网站部署清空。部署初始版本后应记录镜像摘要和发布日志以便审计。

首次公网端口就绪后，在服务器执行：

```sh
/opt/lumo/current/deploy/configure-tls.sh
systemctl list-timers 'lumo-*'
```

## 构建和上传客户端

完整流水线入口为 `pnpm run release`：依次构建四个原生平台、部署服务、上传下载清单，再执行访问、登录、插件、中继、安装包摘要和浏览器验收。它要求提供验证用的 `LUMO_ADMIN_PASSWORD`，默认构建 Windows x64、macOS ARM64 / x64、Android，部署时同步发布 iOS 使用的移动 Web。只发布明确选择的平台时，可以执行 `pnpm run release --platforms mac-arm64,mac-x64,windows-x64,android`。公网尚未就绪时，最后的验收会失败，不能将此状态当作发布完成。

桌面更新签名私钥必须在源码目录之外，或者放在被忽略的 `work/keys`。本机已生成一组专用于这个部署的更新密钥；它是 Tauri 更新签名，不等同于 Apple 开发者签名或 Windows Authenticode。

```sh
export LUMO_PUBLIC_ORIGIN=https://203.0.113.10
export TAURI_SIGNING_PRIVATE_KEY=/secure/lumo-updater.key
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''
export LUMO_UPDATER_PUBLIC_KEY_FILE=/secure/lumo-updater.key.pub
# 在 macOS 构建机分别执行：
pnpm run client:build mac-arm64
pnpm run client:build mac-x64
# 在 Windows 构建机，或已准备 cargo-xwin / clang-cl 的跨平台构建机：
pnpm run client:build windows-x64
# 在准备 JDK 17 / Android SDK 的构建机：
pnpm run client:build android
pnpm run client:publish
```

每个已生成安装包进入官网发布目录，计算 SHA-256 和大小；`client:publish` 上传后在服务器再次校验完整性，并以锁和原子替换合并不同平台条目。未生成的平台不会出现下载按钮。macOS ZIP 包通过 codesign 校验，当前是未公证的预览包；Android 脚本当前使用开发预览签名。Windows 预览安装包未做 Authenticode 签名。

本机的 macOS → Windows 交叉构建使用 `cargo-xwin 0.23.1`、Rust 的 `x86_64-pc-windows-msvc` target、Xcode Command Line Tools 的 clang，以及 cargo-xwin 自动缓存的 Microsoft CRT/Windows SDK。资源编译器是 `.tools/bin/llvm-rc`，通过 `scripts/zig-resource-compiler.py` 调用本地 Zig；需要将 `ziglang` 安装在 `.tools/python` venv。NSIS 3.13 位于 `.tools/makensis/makensis/3.13`，构建入口会自动启用本地包装器并设置 UTF-8 locale，修复 macOS `C` locale 下 NSIS 的 `std::bad_alloc`。NSIS ARM64 bottle 的 SHA-256 为 `02605964f5fb05003331867c10cf89dbfa0bf4eeeca7ee397787a4d8084837ac`，来自 Homebrew 官方 GHCR。上述工具都在忽略目录，不应随应用或服务器发布。Windows 本机使用原生构建工具时不需要这些交叉构建适配。

Android 本机工具目录为 `.tools/jdk17/Contents/Home`、`.tools/android-sdk`、`.tools/gradle-dist/gradle-8.14.3`。构建脚本也支持外部 `JAVA_HOME`、`ANDROID_HOME`。SDK 需要 platform 36、build-tools 35.0.0 / 36.0.0、NDK 27.1.12297006、CMake 3.22.1 和 platform-tools。Gradle 8.14.3 的官方 SHA-256 为 `bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531`，镜像下载后必须与官方摘要比对。

国内网络下载 Google Maven / Maven Central 较慢时，设置 `LUMO_GRADLE_MIRRORS=1`，构建会加载项目提供的 Gradle init script，优先使用阿里云镜像并保留上游仓库作为回退。Android SDK 压缩包也可以从腾讯镜像获取，但必须与 Google 官方 repository XML 的大小和摘要比对后再安装。

当前 iOS 通过网页使用，无需原生签名。如未来需要原生 IPA，iOS 需要完整 Xcode、CocoaPods、Apple 开发者团队及与分发方式匹配的证书/Provisioning Profile。设置 `LUMO_IOS_EXPORT_OPTIONS` 指向已准备好的 ExportOptions.plist 后可执行 `pnpm run client:build ios`。IPA 必须按实际签名范围通过 TestFlight、App Store 或有资格的 Ad Hoc/企业分发安装；不能将 JS 导出包或未签名 IPA 当成可安装成品。手机二维码在 Android 包就绪时直接指向 APK，其余场景提供移动 Web 入口。

## 验证、备份和回滚

```sh
# 在构建机，密码由私密环境变量提供：
LUMO_ADMIN_PASSWORD='<管理员密码>' pnpm run deploy:verify
# 服务器：
docker compose --project-name lumo -f /opt/lumo/current/deploy/compose.yaml ps
docker compose --project-name lumo -f /opt/lumo/current/deploy/compose.yaml logs --tail=100 api
/opt/lumo/current/deploy/backup.sh
/opt/lumo/current/deploy/rollback.sh <已有的旧版本目录名>
```

`deploy:verify` 检查登录与鉴权、官方插件摘要、安装包下载摘要、缺失下载的 404、Nginx WebSocket 加密中继，以及真实浏览器中的管理登录和二维码。报告位于 `work/deploy/verification.json`。`LUMO_VERIFY_TRANSPORT` 仅用于 SSH 隧道验证，报告会明确标注 `ssh-tunnel`；这种结果不能作为公网连通和证书有效的证据。

SQLite 通过在线 backup API 获取包含已提交 WAL 内容的一致快照，完整性检查成功后保存；部署前备份，并通过 `lumo-backup.timer` 每日备份。回滚切换代码与镜像，保留业务数据库和安装包。恢复数据库必须先停止 API，再明确选择完整备份，不要在进程运行时只覆盖 SQLite 主文件。

0.1.3 的配对房间不过期，服务启动会把旧记录迁移为长期配对。重启服务保留 SQLite 中的令牌哈希；显式撤销会关闭两端连接并拒绝旧令牌。中继有双向心跳，合法的同端重连替换残留连接。
