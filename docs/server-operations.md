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

## 客户端发布

GitHub Actions 的 **Client release** 会构建 macOS Apple 芯片、macOS Intel、Windows x64、Android ARM64，以及 Linux x86-64 和 ARM64。Linux 每个架构包括桌面 AppImage、独立 Server DEB 和 tar.gz。iOS 通过移动网页版交付。GitHub Release 附件包括安装包、适用的桌面签名更新包、签名文件、下载清单和版本信息。官网按平台、架构和发布渠道展示对应附件。[GitHub Releases](https://github.com/bubugx/lumo/releases) · [Linux Server 指南](headless-host-linux.md)

### 配置 Actions

在仓库 **Settings → Secrets and variables → Actions** 配置以下值。私有部署可以在自己的 GitHub 仓库配置同名变量。

| 类型 | 名称 | 内容 |
| --- | --- | --- |
| Variable | `LUMO_PUBLIC_ORIGIN` | 客户端应连接的 HTTPS origin。官方构建使用 `https://lumo.org.cn` |
| Variable | `LUMO_UPDATER_PUBLIC_KEY` | 现有桌面更新验证公钥的完整内容 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY` | 对应签名私钥文件的完整内容 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 启用密码保护时填写对应密码 |

已有客户端用内置公钥验证更新，官方流水线应沿用同一对更新密钥。macOS 和 Android 沿用项目的预览分发配置，Tauri 更新签名与操作系统的开发者签名和公证是独立流程。[桌面签名更新](client-updates.md)

### 打包并发布

1. 更新桌面版本号，保持 `apps/desktop/package.json`、Tauri 配置和 Cargo 版本一致，提交 `docs/releases/<版本>.json`。Android 版本和 `versionCode` 独立维护。
2. 在 GitHub Actions 的 **Client release** 从 `main` 运行。选择 `check` 验证打包，或选择 `draft` 生成可审阅的 Release 草稿。草稿附带的 `latest.json` 和 `updates.json` 保存附件 URL、字节数、SHA-256 和签名信息。
3. 检查附件并发布草稿，也可以用 `publish` 模式在校验结束后直接发布。面向用户的下载要求仓库为 Public 且 Release 已公开发布。每个版本使用固定标签，例如 `v0.1.60`。已登记的版本应使用新版本号发布后续构建。

### 登记到官网

首次迁移时先部署本仓库的新版服务、官网和 Nginx 配置。现有官网下载清单和旧安装包可继续用于过渡。

```sh
pnpm run deploy --defer-plugin-registration
LUMO_GITHUB_REPOSITORY=bubugx/lumo pnpm run release --tag v0.1.60
```

`release` 获取公开的 Release 清单，核对 GitHub API 返回的附件大小和 SHA-256，再通过已有的部署 SSH 连接登记签名更新记录和下载清单。登记过程只传输 JSON 元数据。新版网页和 Android 直接访问 GitHub，旧版 Android 使用官网的同源路径并跟随重定向。官网从 `/downloads/latest.json` 获取清单，桌面客户端通过 `/v1/client-updates/…` 检查更新。

若要撤下内容，先通过管理台撤下相应签名更新，并登记一个可用版本的下载清单，再撤下 GitHub Release。官网和客户端的下载入口依赖这些固定地址。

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
