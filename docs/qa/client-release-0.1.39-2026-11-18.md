# 0.1.39 客户端与服务部署

本次发布 macOS Apple Silicon 客户端 0.1.39。新版本沿用现有更新签名密钥，使已安装的 0.1.38 可以检测更新；已发布的旧版本记录保持不变。Intel Mac、Windows 和 Android 保留原下载版本。

会话区域的原生与 DOM 拖放均覆盖消息历史、空白区和输入框，并保留窗口与 WebView 双通道去重。DOM 路径此前仍只挂在输入框，此次移到会话容器。交互回归增加会话区 DOM 文件拖入和重复事件只导入一次的验证。

本地 TypeScript、全仓架构检查及测试通过；会话交互专项通过，桌面 66 个测试文件、425 个用例通过。更新包通过签名、签名版本、实际文件摘要以及篡改拒绝检查。原生事件回调与 DOM 文件拖放有自动覆盖，Finder 的物理手势未自动执行。

服务部署：`20261118T011110240Z`。上一部署：`20261116T141406170Z`。数据库备份：`/opt/lumo/shared/backups/lumo-20261118T011142Z.sqlite`。容器健康、Nginx 配置和 HTTPS 健康检查通过。采用现有 SSH 运维连接完成部署和发布，客户端更新登记沿用标准版本验证、不可覆盖规则及管理员审计，未修改账号或登录状态。

插件目录采用延期注册模式保留已有官方目录，本次没有发布新的 npm 插件包。

公网验证与证据：

- `work/deploy/public-client-release-result.json`
- `work/deploy/drag-drop-deployment-20261118.json`
- `work/deploy/workbench-signature-result.json`
- `work/deploy/screenshots/release-0.1.39-website.png`
- `work/deploy/screenshots/release-0.1.39-administration.png`
- `work/deploy/screenshots/release-0.1.39-mobile.png`
