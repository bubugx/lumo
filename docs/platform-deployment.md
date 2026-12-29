# 平台运行与部署

从零部署、客户端构建变量与管理流程见 [私有部署指南](self-hosting.md)。

## 本地开发

服务端使用 Node.js 22.13 以上、Fastify 5 和 Node 内置 SQLite，源码为 `apps/server/src/*.ts`，无需安装 Python。开发其他端时，另需桌面对应的 Tauri 2 / Rust 工具链。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run dev:server
pnpm run dev:web
pnpm run dev:admin
pnpm run dev:mobile
```

四个终端分别运行；也可用 `pnpm run dev:all` 同时运行。桌面原生应用单独用 `pnpm run desktop`。官网默认 1430，后台 1431，服务 4545，Expo Web 8081。首次本地服务没有插件属于正常状态；市场只展示发布并审核通过的真实 npm 版本。

`.env` 不应加入版本库。常用变量：

| 变量 | 用途 |
| --- | --- |
| `LUMO_SERVER_HOST` | 开发默认 `127.0.0.1`，反向代理容器按实际网络设置 |
| `PORT` | 服务端口，默认 4545 |
| `LUMO_SERVER_DB` | SQLite 路径；相对路径以进程工作目录为基准，通过 workspace 脚本启动时为 `apps/server`；生产建议绝对路径 |
| `LUMO_SERVER_SECRET` | 用于统计散列的随机服务密钥；未设置时首次生成并保存到 DB |
| `LUMO_WEB_ORIGINS` | 允许官网与后台跨域的完整来源，用逗号分隔 |
| `LUMO_ADMIN_EMAIL` | 首次管理员账户邮箱 |
| `LUMO_ADMIN_PASSWORD` | 首次管理员密码，至少 12 字符，无内置默认值 |
| `VITE_LUMO_API` | 构建时服务地址；开发读取根目录 `.env`，正式打包通过进程环境变量覆盖 |
| `NODE_ENV` | 生产设置 `production`，启用 Secure Cookie |

管理员环境变量只在该邮箱尚不存在时创建账户，不重置已有密码。请在首次部署完成后从运行环境移除初始密码。服务端不提供在线找回流程，必须妥善管理自己的运维凭据。

## 构建

```sh
pnpm run check
pnpm test
pnpm run build
pnpm run desktop:build --bundles app
CI=1 EXPO_OFFLINE=1 pnpm --filter @lumo/mobile exec expo export --platform all --output-dir ../../work/mobile-export
pnpm run plugin:pack
# 已安装 JDK 17 / Android SDK 时：
pnpm run mobile:android
```

官网输出 `apps/web/dist`，后台 `apps/admin/dist`；移动端 Web 默认输出 `apps/mobile/dist`，上面的全平台导出放在 `work/mobile-export`。桌面 macOS 应用位于 `apps/desktop/src-tauri/target/release/bundle/macos/Lumo.app`。导出 Hermes 包不是生成 IPA / APK，原生编译和签名见 [移动端](mobile.md)。

## 部署方式

### 官网客户端下载

官方安装包由 GitHub Releases 提供。官网保留下载和更新清单，具体构建及登记步骤见 [客户端发布](server-operations.md#客户端发布)。以下本地暂存方式用于本机开发或自行托管安装包。

桌面自动检查、签名更新与后台发布流程见[客户端应用更新](client-updates.md)。它使用更新专用签名包，与官网首次安装的 ZIP 下载分开管理。

官网 `/download` 是独立下载页，首页「开始使用 Lumo」、顶部「下载 Lumo」均指向这里；旧 `/#download` 自动替换为新路由。浏览器只识别平台，不保证可以取得真实 CPU 和操作系统版本。页面提供手动平台 / 架构选择；无法确认处理器时会提示用户核对，不会把 Apple Silicon 浏览器中的 `Intel Mac` 字样当成 Intel 机器。

构建官网前，将实际客户端安装包加入发布目录。例如已有 macOS Apple 芯片开发预览 ZIP：

```sh
pnpm run web:release --file /absolute/path/Lumo-macOS.zip --platform mac-arm64 --version 0.1.0 --preview
pnpm --filter @lumo/web run build
```

脚本计算 SHA-256 / 大小，将文件复制到被 Git 忽略的 `apps/web/public/downloads/`，原子更新 `latest.json`。Vite 开发服务直接提供下载，生产构建复制到 `apps/web/dist/downloads/`。自行托管安装包时可运行 `pnpm run client:publish` 一并发布这些文件，`latest.json` 使用 `Cache-Control: no-cache`。下载不要求登录，不依赖插件服务。不要把 SPA 回退页面返回给不存在的 `/downloads/*` 文件，缺失文件应返回 404。

下载清单只登记实际构建并验证的产物，同平台的新版本替换对应条目。带内容摘要的安装包 URL 避免旧缓存覆盖。未登记的平台显示「正在准备中」，清单请求失败时显示加载错误。公开 macOS ARM64 和 Intel 安装包使用 Apple Developer ID 签名并完成公证。下载页也提供 Windows x64、Android ARM64 开发预览，以及从 `0.4.0-beta` 开始提供的 Linux x86-64 和 ARM64 包。Linux 桌面使用 AppImage，独立 Server 使用 DEB 或 tar.gz。Beta 发布使用 `/downloads/preview.json`，稳定下载使用 `/downloads/latest.json`。iOS 使用网页入口。[客户端发布流水线](client-release-pipeline.md)

初期使用已有服务器的一个 Node 进程、一个 SQLite 文件和现有反向代理即可。官网与后台静态文件可以放在同一服务器或静态托管免费额度中；静态站点需将未知路径回退到 `index.html`。官网、后台与 API 建议部署在同一主域的子域，避免跨站 Cookie 限制。

API 前必须有可信 HTTPS 反向代理，转发 `/v1/relay` 的 WebSocket Upgrade，保持适当的长连接超时。桌面打包通过 `VITE_LUMO_API` 或 `LUMO_PUBLIC_ORIGIN` 指定 HTTPS 服务，官网、后台和部署后的移动 Web 默认使用同源 API。桌面配对、插件市场、用户反馈和匿名统计使用注入的地址。移动端从配对二维码自动取得服务地址；更换服务后需重新配对，不会将旧服务的令牌发给新服务。`LUMO_WEB_ORIGINS` 精确列出官网与后台域名。默认直接启动不信任转发头。生产 Docker API 仅绑定主机回环端口，Nginx 覆盖 `X-Forwarded-For`，服务通过 `LUMO_TRUSTED_PROXY_IPS` 仅信任直接代理的精确 IP；当前容器网关为 `172.18.0.1`。若更换 Docker 网络，应先确认网关并同步该部署参数，禁止将任意来源设为可信代理。

SQLite 所在目录使用持久化磁盘，仅服务账户可读写。备份请使用 SQLite 在线备份接口或先干净停止服务后复制数据库，不能运行中只复制主文件而忽略 WAL。安装包在 npm，知识库与会话在用户电脑，服务不存储或缓存这些内容（包括密文历史）。服务自动请求日志默认关闭；部署反向代理时也不要记录移动中继消息、请求正文、鉴权头或配对链接。手机连接后从在线桌面读取，桌面不在线时没有服务端历史可读取。

中继房间的在线 socket 保存在进程内，当前部署一个实例；重启会断开两端，用户重新连接后再次确认。不支持无状态横向多实例负载均衡。公网服务应另行设置连接数、网关请求量和监控预算，防止滥用免费资源。

## 部署验证与耗时记录

从固定提交的干净源码目录运行：

```sh
pnpm run deploy
# 明确要求复用 CI，条件不满足时直接失败：
pnpm run deploy --validation verified
# 调试或需要完整复测时：
pnpm run deploy --validation full
```

默认 `--validation auto` 先检查 GitHub origin、HEAD、已跟踪与未跟踪源文件，并查询该提交在同一仓库的成功主分支 Verify。全部满足时复用工作区检查与测试结果；工作区有改动、来源不明、CI 尚未成功或 GitHub 读取不可用时，自动执行原有 `pnpm run check` 和 `pnpm test`。自动 CI 查询仅尝试一次、限时 5 秒，避免网络不通时为可选复用长时间等待。`verified` 模式在上述条件不满足时停止，不提供无条件跳过测试的开关。前端构建后再次核对 HEAD 与工作区，防止检查期间源码变化。

部署开始时先用非交互 SSH 检查连接、现有运行配置和 Docker Compose；连接超时 15 秒，长连接每 15 秒保活，最多三次未响应即结束。既有 SSH master 仍可由 `LUMO_SSH_CONTROL` 提供。这样认证或断连问题可以在执行构建前暴露，不会等待密码输入。

10 个官方插件的 npm 公开清单按并发 3 验证，HTTP 404、清单差异仍立即失败。官网、管理后台和移动 Web 的生产构建最多同时执行两个。数据库备份、容器健康检查、插件登记和激活过程继续执行；没有通过跳过这些步骤换取速度。

每次部署将验证选择、各构建步骤和 SSH 操作的耗时写入 `work/deploy/<release>/deployment-report.json`。记录不包含部署密码、token、私钥或远端命令的参数。对比部署耗时时应区分等待、检查、构建、传输和远端激活，不把整个过程计为编译。

浏览器验收按页面实际元素就绪继续执行，不等待页面所有网络请求停止。若本机系统代理导致二维码或静态资源等待，可为本次验收显式选择直连：

```sh
LUMO_BROWSER_DIRECT=1 pnpm run deploy:verify
```

该选项只影响本次验收启动的浏览器，不修改系统代理或线上页面。需要代理访问生产地址的环境继续使用原有浏览器设置。管理员登录验证仍需要已有管理员凭据，不会创建或重置账号。

## API 概览

| 路径 | 权限与用途 |
| --- | --- |
| `GET /health` | 存活与版本 |
| `GET /v1/plugins`、`GET /v1/plugins/:id` | 匿名目录、公开版本 |
| `POST /v1/plugins/updates` | 匿名检查已安装版本更新 |
| `/v1/auth/register`、`login`、`admin/login`、`logout`、`me` | 发布者账户与 Cookie 会话 |
| `GET/POST /v1/publisher/plugins` | 登录后查看与提交自己的 npm 版本 |
| `/v1/admin/plugins`、`/:id/review`、`/:id/official` | 管理员审核、下架、官方标记 |
| `GET /v1/admin/analytics`、`/audit` | 管理员聚合统计与操作记录 |
| `POST /v1/pairings`、`DELETE /v1/pairings/:id` | 匿名创建配对、桌面角色令牌撤销 |
| `GET /v1/relay` | WebSocket，首帧认证角色令牌，后续仅转发密文 |
| `POST /v1/telemetry` | 可关闭的数值白名单聚合（新安装默认开启，保留已有关闭选择） |

账户写接口还要求允许的 Origin 与 `X-Lumo-Client: web`。版本号必须是具体 semver，不能使用 `latest`。插件发布、审核和权限约定见同仓的 [插件文档](plugin-api.md)。

生产入口和 SSH 目标由私密部署配置管理，源码仅保存通用模板；服务支持可信 IP / 域名 TLS 证书。知识空间已真实发布为 `@lumo-app/knowledge-studio@0.1.3`，市场记录指向 npm，桌面端直接从 npm 下载。移动端支持扫描电脑二维码自动连接，并保留电脑确认步骤。Android 安装包使用开发预览签名。iOS 按当前方案使用移动 Web，可在 Safari 中添加到主屏幕。当前状态及维护操作见 [服务器运维](server-operations.md)。


插件发布控制台、管理员后台、账户行为及统计口径见 [插件发布与管理中心](publisher-and-admin.md)。官网真实图片来源见 [产品截图](product-screenshots.md)。

## 用户主动问题反馈

反馈弹窗、日志位置、管理中心入口与存储限额见[问题反馈](feedback.md)。这是用户主动提交诊断日志、问题描述及截图的功能，与匿名计数上报、移动中继分开保存。服务使用现有 SQLite，反馈和图片保留 90 天；不会因此同步会话历史或知识库。反向代理需允许 8 MiB 请求体。
