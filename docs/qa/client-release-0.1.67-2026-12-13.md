# Lumo 0.1.67 发布验收

## 发布结果

- GitHub 正式发布：https://github.com/bubugx/lumo/releases/tag/v0.1.67 ，已标记 Latest。
- 发布任务：https://github.com/bubugx/lumo/actions/runs/49114197069 ，成功完成；11 个手工发布附件逐一按 GitHub 提供的大小及 SHA-256 与本地已验证产物对照通过。
- 产品源码提交为 `ba75c2ada36113ca86d21b12234e5b724ec1775d`；发布标签指向 `68d64199096e167f10a8d24c4fd43b6b1b99dc74`，后续提交仅整理发布传输与验收记录。
- macOS Apple Silicon、macOS Intel、Windows x64 均重新构建为 0.1.67。Android 维持 0.1.24，沿用此前公开发布并重新核验 SHA-256 的同一 APK。
- 三个桌面平台的安装包和更新包已同步到 https://lumo.org.cn 的下载目录，旧文件保留；服务器提供的下载大小与远端文件 SHA-256 均已核验。
- 0.1.38、0.1.65、0.1.66 的三个平台更新接口均返回 0.1.67、匹配的签名及下载 URL；当前 0.1.67 返回 204，API health 正常。

## 持久签名

macOS 两个架构均由 `Lumo Desktop Signing` 长期自签名证书签署，证书有效期至 2046-12-08。公开指纹为 `38F6D4452869D92A93ED213543050B8DDE08BF0D`。两版二进制的 CDHash 不同，默认 designated requirement 相同，绑定 `studio.lumo.desktop` 和同一证书根；签名完整性、固定证书身份及更新包篡改拒绝检查通过。

私钥以加密 PKCS#12 保存在仓库外受保护目录，并另存本机备份。用户明确批准后，已将同一加密证书和导入密码分别配置到 GitHub Actions 的 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD` Secrets，页面确认创建成功。私钥和密码未提交到 Git。

现有 Minisign 更新公钥保持不变，所有桌面更新包签名绑定 0.1.67 版本。用于传输公开构建包的临时归档分支在发布核验后清理。

## 检查

- 桌面测试 93 个文件、576 项通过。
- 发布脚本测试 29 项通过，含真实长期证书跨二进制重签的身份连续性测试。
- 原生权限和更新专项共 6 项通过。
- 桌面 TypeScript、原生脚本类型、ESLint、Prettier、原生构建、架构检查与 diff 检查通过。
- macOS 两架构安装包和更新包均复核原生签名、固定证书、应用标识、版本与 Minisign；Windows 安装包构建和更新签名验证通过。

完整机器结果与日志：`work/release-0.1.67/release-result.json`、`server-result.json`、`macos-signature-result.json` 及同目录构建日志。

## 实际边界

旧 ad hoc 身份首次切换到长期证书身份时，macOS 可能要求重新确认一次辅助功能或录屏授权。真实用户首次授权后的跨版本 TCC 保留测试尚未执行；本次已验证的是稳定代码签名身份及发布、下载、更新验证链路。自签名证书不等于 Apple 公证，也不会覆盖用户撤销、系统再确认或管理员策略。未替换本机 `/Applications/Lumo.app`。
