# 客户端 0.1.42 服务器发布验证

2026-11-18（Asia/Shanghai），通过用户恢复的 SSH 复用连接完成重新打包与发布。此次平台为 macOS Apple Silicon / `darwin-aarch64`。官网其他平台保持原有版本：macOS Intel 和 Windows 为 0.1.38，Android 为 0.1.16。

## 发布结果

- `pnpm run client:build mac-arm64` 成功。
- 代码签名、嵌入更新公钥、更新包签名、签名版本及篡改拒绝校验通过。
- 安装包与签名更新包通过 `client:publish` 上传，远端按大小及 SHA-256 验证后原子更新下载清单。
- 使用现有管理员身份在服务器登记并发布 0.1.42，保留发布审计及版本不可覆盖约束。
- 官网下载清单、安装包和签名更新包均已从公网下载并验证 SHA-256。
- 0.1.38、0.1.39、0.1.41 可获得 0.1.42 更新；0.1.42 返回 HTTP 204，不重复更新。
- 公开 HTTPS API 健康检查通过；匿名管理接口返回 401；不存在的下载返回 404。
- 官网、管理台、移动端公开入口可正常渲染，未发现 JavaScript 运行错误。这是入口回归检查，此次没有重新部署这些应用的前端或后端代码。

## 下载

安装包：<https://lumo.org.cn/downloads/Lumo-0.1.42-mac-arm64-7c32a00a2815.zip>

大小：19,055,284 字节。SHA-256：`7c32a00a281555ab4b49066901b8054cba1706af389bbb5ca4dee8510b42826f`。

更新接口：<https://lumo.org.cn/v1/client-updates/darwin/aarch64/0.1.39>

本地验证记录：`work/deploy/public-client-release-result.json`。此版本已登记发布，后续变更应使用新版本号。
