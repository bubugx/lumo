# Lumo 免费部署方案与数据存储说明

> 国内访问优先场景请采用后续核查的[国内云部署与 MySQL 方案](china-deployment.md)。本文保留海外免费资源对比，不再把海外免费虚拟机作为国内用户的首选。

核查日期：2026-10-31。下列额度来自本次实际访问的平台官方资料，不是已在这些平台完成部署的验收结果。免费计划、区域库存和条款可能变化，开通时应再次核对控制台。本文只给出方案，没有创建云账号、发布服务或上传本机数据库。

## 推荐

如果希望尽量沿用当前实现，优先申请 **Oracle Cloud Always Free 虚拟机**：运行 Node.js 22.13+、Fastify 和单实例 WebSocket 中继，把 SQLite 放在持久卷；反向代理提供 HTTPS/WSS。官网和管理端是静态站点，可以放在同一台机器，也可以单独放 Cloudflare Pages。

如果希望减少服务器维护，选择 **Cloudflare Workers + D1 + Durable Objects**，免费额度适合初期小规模服务。但这需要开发适配版本：不能把当前 Node 服务直接上传到 Workers，不能直接使用 `node:sqlite` 或内存 `Map` 中继。

没有一个已核实的免费方案能同时保证无限量、永久稳定、不受休眠/额度影响，并且零改动运行当前所有服务。

## 对比

| 平台 | 已核实免费资源 | 对当前服务的适配 | 主要限制 |
| --- | --- | --- | --- |
| Oracle Cloud Always Free | 文档当前列出 A1 每月 1,500 OCPU 小时、9,000 GB 内存小时，约 2 OCPU / 12 GB；合计 200 GB 启动卷/块存储；10 TB/月出站流量；还列出最多两个 E2.1.Micro AMD 实例 | 最接近直接部署。Node、SQLite、WebSocket 可运行在 Linux VM 上；数据库放持久卷 | 注册需要符合要求的信用卡/借记卡验证；区域可能无免费实例库存；符合闲置条件的实例可能被回收；免费服务无 SLA。应以控制台 Always Free 标记为准，不把 $300 / 30 天试用额度当长期资源 |
| Cloudflare Workers + D1 + Durable Objects | Workers 10 万请求/日、10 ms CPU/次；D1 500 万行读取/日、10 万行写入/日、总计 5 GB；DO 免费请求 10 万/日、13,000 GB-s/日，免费使用 SQLite 后端 | 需要改 API 运行时、数据库访问和配对中继。WebSocket 应使用 DO Hibernation API；只存房间元数据，聊天密文仍只转发 | 各产品分别计量；D1 按扫描/修改的行数计费，不是 API 次数。当前同步 scrypt 登录校验也需适配 CPU 限制。休眠后不能依赖内存保存房间状态或 socket 关联。需验证密文不入库 |
| Neon Free | PostgreSQL 每项目 1 GB、100 CU-hours/月、5 GB 网络传输/月；闲置自动缩零 | 提供数据库，不提供当前常驻 Fastify/WebSocket 主机；要将 SQLite 访问改为 Postgres，并另配服务主机 | CPU 小时/流量用完会暂停到下一周期；不能只换一个数据库 URL 就兼容现有代码 |
| Supabase Free | PostgreSQL 每项目 500 MB、1 GB 文件存储、5 GB 出站；最多两个活跃免费项目 | 带数据库管理界面、Auth 等，但不是现有 Node 服务的完整免费替代；需要迁移数据库并另处理服务/中继 | 一周不活跃会暂停；Free 不含自动备份。不要将其 Realtime 表同步用于存储聊天历史 |
| Railway Free | 先有 $5 / 最长 30 天试用，之后 Free 为 $1/月免费信用额度 | 更接近 Node 服务部署环境，但必须核算常驻内存、磁盘、流量是否能落在 $1 内 | 不能承诺能免费持续运行整套服务；试用卷有过期删除政策，不能把试用数据库当长期持久存储 |

Oracle 配额按本次官方资源页列出的 **2 OCPU / 12 GB** 整理，没有沿用网上常见的旧版 4 OCPU / 24 GB 数字。不同账户实际权益以控制台为准。

Cloudflare Pages 免费静态站点目前允许每月 500 次构建、单个站点 20,000 个文件，足以承载当前官网、文档、插件控制台和独立管理端的静态产物。登录、审核和统计 API 仍然需要服务端；Pages 静态托管本身不能运行当前 Fastify 服务。

Render 官方免费服务页面本次通过 Python 和 curl 均遇到 TLS 连接失败，因此不把其额度写成已核实的推荐。本报告也未把需要购买独立服务器的“免费服务器面板”当免费云主机。

## 现有服务的数据存放位置

本次用 `lsof` 检查正在监听 `127.0.0.1:4545` 的 Node 进程，实际打开的是：

```text
/Users/hoja/workspace/study/lumo/work/platform-verify.sqlite
/Users/hoja/workspace/study/lumo/work/platform-verify.sqlite-wal
/Users/hoja/workspace/study/lumo/work/platform-verify.sqlite-shm
```

这是当前本机联调服务的数据库，尚未迁到云端。只读查询的逻辑数据库体积为 94,208 字节（92 KiB），当时有 6 行按天统计、3 个估算草图。这是测试数据的即时快照，不代表真实用户规模，也不包括 WAL/SHM 文件占用。

正常入口的默认数据库是 `.data/lumo.sqlite`，可以用 `LUMO_SERVER_DB` 覆盖。相对路径取决于进程工作目录；通过 `npm start -w @lumo/server` 启动时对应：

```text
/Users/hoja/workspace/study/lumo/apps/server/.data/lumo.sqlite
```

云端 VM 建议显式配置持久磁盘路径，例如：

```dotenv
LUMO_SERVER_HOST=0.0.0.0
PORT=4545
NODE_ENV=production
LUMO_SERVER_DB=/var/lib/lumo/lumo.sqlite
LUMO_WEB_ORIGINS=https://www.example.com,https://admin.example.com
```

此示例只描述预期部署配置，不是已经创建的公网服务。管理员初始密码、服务随机密钥通过部署环境设置，不能放进前端包或源码。

## 数据内容与保留期限

| 数据 | 存储方式 | 保留 |
| --- | --- | --- |
| 启动次数、任务成功/失败计数、每日活跃安装估计 | SQLite `daily_stats`，按 UTC 日期和平台聚合 | 400 天，启动及每小时清理 |
| 去重估算 | SQLite `daily_sketches`，HyperLogLog 每个草图 4,096 字节 | 每日草图 400 天，累计草图持续保留 |
| 原始事件和原始随机安装 ID | 不落库；接收后进行 HMAC 与草图更新 | 0 天 |
| 发布者/管理员账户、密码散列、登录会话 | 同一 SQLite 的 `users`、`sessions` | 账户保留；会话默认 7 天，到期清理 |
| 插件名称、npm 包与版本、审核状态、权限清单、tarball 地址和完整性摘要 | `plugins`、`releases` | 随平台目录保留；插件包本体在作者的 npm 仓库 |
| 平台审核操作记录 | `audit` | 90 天 |
| 配对房间 ID、两端令牌的散列、有效期 | `rooms` | 按有效期清理；在线连接在进程内存中 |
| 用户对话、项目、文件、知识库、模型 API Key | 用户设备的 `~/.lumo` / 应用本地目录 | 服务不保存这些数据 |
| 手机与桌面之间的加密控制消息 | 在线 WebSocket 转发，断线不补存 | 不保存明文或密文聊天历史 |

客户端统计默认关闭。开启后采用内存队列，每 10 分钟尝试批量发送，并在启动时上报；不在客户端持久化原始统计队列。统计不是可靠计费或审计系统，离线、进程退出、重试等可能影响计数。

HyperLogLog 估算误差约 1.6%，安装量不等于实名用户人数。五个平台的每日草图按 400 天估算，寄存器本身约 7.8 MiB；另有 SQLite 页面和索引等开销。当前设计无需额外购买分析数据库。

## 采用 Oracle 的部署形态

1. 一台满足 Always Free 条件的 Linux VM，安装 Node 22.13+，先以单实例运行服务。
2. `/var/lib/lumo` 放数据库；为服务进程设置最小文件权限。VM 数据库是应用自管 SQLite，OCI 卷负责持久化，不代表有托管数据库管理控制台。
3. Caddy 或 Nginx 提供 HTTPS/WSS；公网仅开放所需端口。官网、后台和 API 配置对应的域名与允许来源。
4. SQLite 采用在线备份 API 或一致性快照。不要运行中只拷贝 `.sqlite` 主文件而漏掉尚未 checkpoint 的 WAL。
5. 节点重启后在线中继会断开，客户端需重连。当前不能把多副本放在随机负载均衡后；要扩容中继需额外的房间路由设计。
6. 上线前验证发布者登录、管理员审核、插件下载更新、统计、桌面与手机配对，及目标用户网络环境下的连通性。本次未在海外免费云主机实测中国大陆网络性能。

## 官方来源

- [Oracle Always Free 资源明细](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [Oracle Free Tier FAQ：信用卡、试用与免费服务](https://www.oracle.com/cloud/free/faq/)
- [Cloudflare Workers 价格与免费额度](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare D1 价格](https://developers.cloudflare.com/d1/platform/pricing/)
- [Cloudflare Durable Objects 价格](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Cloudflare Pages 限制](https://developers.cloudflare.com/pages/platform/limits/)
- [Neon 价格](https://neon.com/pricing)
- [Supabase 价格](https://supabase.com/pricing)
- [Railway Free Trial / Free](https://docs.railway.com/pricing/free-trial)
