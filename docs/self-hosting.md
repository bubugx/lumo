# 私有部署 Lumo

适合团队在自己的网络和域名下运行设备中继、管理后台、插件目录、下载及更新服务。桌面继续在用户电脑上运行 Agent、读写项目和保存会话。配置的模型、通知渠道及公开 npm 插件仍按各自的服务地址访问。体验官网提供的预编译客户端，见 [Lumo 官网下载](https://lumo.org.cn/download)。

## 1. 准备服务

推荐用一个设备均可访问的 HTTPS 域名，例如 `https://lumo.example.com`。在 Linux 服务机上准备 Docker Engine、Compose、Nginx 和 Python 3。构建机使用 Node.js 22.13+ 和 pnpm 10.33.0。域名解析、TLS 证书及防火墙由部署方负责，浏览器和原生设备都需要信任证书。个人仅使用本机开发服务时，允许通过回环 HTTP 访问。

在服务器创建持久目录。Compose 中的 API 容器以 UID 1000 运行，宿主机 API 端口只绑定回环。

```sh
sudo install -d -m 0755 /opt/lumo/shared/{downloads,acme} /opt/lumo/releases
sudo install -d -m 0700 -o 1000 -g 1000 /opt/lumo/shared/data
sudo test -e /opt/lumo/shared/runtime.env || sudo install -m 0600 /dev/null /opt/lumo/shared/runtime.env
sudoedit /opt/lumo/shared/runtime.env
```

首次创建时写入以下值。用自己的域名、管理员邮箱及密码，服务密钥可通过 `openssl rand -hex 32` 生成。已有实例请直接编辑现有文件。

```dotenv
NODE_ENV=production
LUMO_SERVER_HOST=0.0.0.0
PORT=4545
LUMO_SERVER_DB=/data/lumo.sqlite
LUMO_SERVER_SECRET=<生成独立随机密钥>
LUMO_WEB_ORIGINS=https://lumo.example.com
LUMO_ADMIN_EMAIL=admin@example.com
LUMO_ADMIN_PASSWORD=<设置至少 12 个字符的初始密码>
```

## 2. 部署 API、站点与管理后台

在构建机的仓库根目录运行以下命令。部署入口沿用项目现有的单机 SSH 流程，要求 SSH 用户有权写入 `/opt/lumo`、管理 Docker、Nginx 和 systemd。已有 TLS 终止入口的团队也可以直接使用 Compose 和 Nginx 模板，分别把三个静态产物放到站点、`/admin/` 和 `/mobile/` 下。

```sh
pnpm install --frozen-lockfile
cp deploy/.env.local.example deploy/.env.local
chmod 600 deploy/.env.local
```

将 SSH 目标、域名和管理员填写到 `deploy/.env.local`。`LUMO_DEPLOY_ADMIN` 与 `runtime.env` 中的管理员邮箱对应。已有服务环境变量优先。首次部署可保留空的插件目录，之后直接在管理后台审核插件。

```dotenv
LUMO_DEPLOY_HOST=deploy@203.0.113.10
LUMO_PUBLIC_ORIGIN=https://lumo.example.com
LUMO_TLS_DOMAIN=lumo.example.com
LUMO_DEPLOY_ADMIN=admin@example.com
```

```sh
pnpm run deploy --defer-plugin-registration
curl --fail --silent https://lumo.example.com/health
```

`deploy` 会上传静态构建并启动 API。首次需要在反向代理上配置 TLS，再运行 HTTPS 健康检查。保留 `/v1/` 下的 API 和 WebSocket Upgrade，`/downloads/` 指向持久下载目录，`/connect` 和 `/download` 由官网 SPA 提供。移动 Web 的 `/_expo/` 及 `/assets/node_modules/` 由移动端构建提供。使用项目自带的域名证书脚本时，它会同时为域名和 `www.` 别名申请证书，这两个 DNS 记录都要指向该机。仅需一个域名的部署可以使用现有 TLS 反向代理或自行配置 Nginx 证书。[Nginx 模板](../deploy/nginx.conf) · [服务器维护](server-operations.md)

浏览器生产构建默认访问当前站点的 API。自行构建静态资源时使用下面的命令。发布后台时，`/admin/` 是资源基础路径。

```sh
VITE_LUMO_API=same-origin VITE_LUMO_ADMIN_URL=/admin/ pnpm --filter @lumo/web run build
VITE_LUMO_API=same-origin pnpm --filter @lumo/admin run build --base=/admin/
CI=1 EXPO_OFFLINE=1 EXPO_PUBLIC_LUMO_API=same-origin pnpm --filter @lumo/mobile run build
```

## 3. 构建指向私有服务的客户端

| 变量 | 作用 |
| --- | --- |
| `LUMO_PUBLIC_ORIGIN` | `client:build`、`deploy` 及发布脚本使用的 HTTPS origin。格式为协议、域名和可选端口 |
| `VITE_LUMO_API` | 桌面打包时指定 API。原生和 WebView 使用同一个值，覆盖 `LUMO_PUBLIC_ORIGIN`。影响配对、市场、反馈、统计及移动端入口 |
| `EXPO_PUBLIC_LUMO_API` | Android/iOS 原生包的统计与 Android 下载更新。移动 Web 默认同源，设备中继从配对二维码读取 |
| `LUMO_UPDATE_SERVICE` | 可选的桌面签名更新服务，默认使用桌面 API |
| `LUMO_UPDATER_PUBLIC_KEY` | 桌面内置的更新验证公钥。私钥和密码通过构建机或 CI 密钥配置提供 |

这些值在构建时注入。服务域名更换后，重新构建并分发对应客户端，然后重新生成二维码配对。只将可公开的值放入 `VITE_*` 或 `EXPO_PUBLIC_*`。

先构建一个私有部署的桌面安装包。macOS 可选 `app,dmg`，Windows 构建机改用 `nsis`。设置 API 即可构建，自动更新需要额外配置签名。

```sh
VITE_LUMO_API=https://lumo.example.com pnpm run desktop:build --bundles app,dmg
```

Android 安装包需要 JDK 17、Android SDK 和 Gradle。可用下方命令构建预览 APK，或运行 `LUMO_PUBLIC_ORIGIN=https://lumo.example.com pnpm run client:build android` 同时暂存下载清单。iOS 可直接使用私有站点的 `/mobile/`，在 Safari 添加到主屏幕。

```sh
EXPO_PUBLIC_LUMO_API=https://lumo.example.com pnpm run mobile:android
```

可以用自己的 GitHub Release 分发安装包，部署方只同步下载清单和签名更新信息。没有公开 Release 地址的团队可将自己构建的安装包放到私有站点。例如已有 Android 安装包时：

```sh
pnpm run web:release --file /absolute/path/Lumo.apk --platform android --version 0.1.19 --preview
pnpm run client:publish
```

发布命令读取 `deploy/.env.local`，把安装包和 `latest.json` 发布到该站点的持久目录。私有构建使用独立 checkout 或清理后的暂存目录，发布前核对清单中的各平台包均由同一部署的配置构建。桌面签名更新使用独立公钥与签名产物，在后台的「客户端发布」管理。如果启用签名更新，先分发嵌入对应验证公钥的基础版本。[桌面签名更新](client-updates.md) · [移动端构建](mobile.md)

## 4. 管理与验证

1. 打开站点的 `/admin/`，用首次启动时创建的管理员账号登录。修改环境文件中的初始密码不会重置现有账户。将运行环境文件和 SQLite 备份保管在服务器侧。
2. 发布者可以在官网提交已存在的 npm 包版本，管理员在管理台审核、标记和下架。首装的空市场可以正常使用。当前市场通过公开 npm 分发包，封闭网络可使用桌面「安装本地插件」加载随团队交付的插件目录。[插件开发和发布](plugin-api.md)
3. 用自己的桌面包打开「设置 → 设备与协作」。确认下载链接和配对入口使用私有域名，再用同域名的移动网页版或私有 Android 包扫描配对码。电脑端确认后，检查会话是否能读取和更新。
4. 在后台验证插件审核、反馈和统计。检查桌面更新、Android 下载清单及实际安装包都来自自己的发布服务；若未配置签名更新，从发布者的下载页获取桌面新版。[管理中心](publisher-and-admin.md)
5. 定期备份 `/opt/lumo/shared/data` 中的 SQLite（使用项目在线备份脚本）、下载产物和私密运行配置。用备份恢复到隔离环境后检查 `/health` 和后台。应用更新与回滚步骤见 [服务器维护](server-operations.md)。

若访问范围限于团队，在入口代理或 VPN 控制访问。桌面与移动设备都要能访问同一服务。配对房间使用端到端加密中继，管理员后台可查看服务端保存的聚合统计和用户主动提交的反馈。

如果使用团队任务协作（Beta），让参与成员的桌面客户端连接同一私有服务，并确认反向代理支持 `/v1/edge-relay` 的 WebSocket Upgrade。团队创建电脑需要运行 Lumo 并保持在线，其他成员才能加入并同步。操作步骤见[团队任务使用指南](user-guide.md#团队任务管理与分派beta)。
