# macOS 权限识别与更新身份修复

## 已核实的原因

- 本机 `/Applications/Lumo.app` 为 0.1.65，Bundle ID 为 `studio.lumo.desktop`。`codesign -d -r- --verbose=4` 返回 `Signature=adhoc`、`TeamIdentifier=not set`，默认 designated requirement 为 `cdhash`。版本更新改变二进制后，旧授权对应的签名要求可能不再匹配。
- 基础 Tauri 配置曾固定 `signingIdentity: "-"`，发布脚本只验证签名完整性，没有验证 Developer ID、固定团队或稳定签名要求；GitHub 发布流程也未导入 Apple 代码签名证书。Minisign 更新签名不能代替 TCC 所依赖的 Apple 应用签名。
- 开发启动与正式安装使用相同的应用标识；排查时本机还运行着 `target/debug/lumo`。开发版现已独立为 `studio.lumo.desktop.dev`。
- 录屏在任务批准前和截图前两次用 CoreGraphics preflight 拦截操作，并丢弃 ScreenCaptureKit 的原始错误；无法区分真实拒绝、预检滞后和普通截图失败。
- 辅助功能在没有窗口时直接建议重新授权；AppleScript 的 `-1719` 等普通错误也被归为权限问题。

## 代码行为

- 正式构建固定使用 `macos-signing.json` 中的长期自签名证书指纹，校验证书、签名完整性、签名标识、Bundle ID、版本和不依赖 cdhash 的身份。无证书 CI 检查使用独立的 `studio.lumo.desktop.check`，不再占用正式身份。
- 应用包、DMG 和更新归档分别进入签名检查；归档内部版本必须与发布版本一致。正式发布工作流导入临时证书钥匙串并清理；配置缺失时失败，不回退到 ad hoc。
- macOS 客户端安装前先验证更新来源，再在私有临时目录解压，确认 Bundle ID、应用版本和当前应用的 designated requirement。变更身份、损坏或不完整的包在替换当前应用前被拒绝。归档限制路径、外部链接和解压体积，失败后清理本次临时目录。
- 任务批准后直接调用 ScreenCaptureKit，只有实际的 `SCStreamErrorUserDeclined`（同一错误域下的 -3801）引导录屏授权，其他错误保留具体原因。错误域已从当前系统框架读取核实。旧系统保留 CoreGraphics 检查和系统原生请求。
- 辅助功能仍依据原生信任状态检查；没有可读窗口不再等同于权限缺失。真正拒绝时提示当前运行的应用路径，帮助区分 `/Applications`、DMG、开发构建等副本。

## 验证

- `cargo check --lib` 通过。
- `cargo test --lib computer_tools:: -- --nocapture`：2 项通过，覆盖权限副本提示、真实录屏拒绝与普通错误分类。
- `cargo test --lib client_updates:: -- --nocapture`：4 项通过，覆盖主窗口调用限制、哈希绑定身份拒绝、更新包结构及签名拒绝、内部和外部链接以及临时目录清理。
- Node 发布脚本套件通过；签名专项使用真实 `codesign` 构造并重签临时应用，复现 ad hoc 更新不满足旧身份，检查错误 Bundle ID、篡改文件、过时更新归档版本，以及开发 / Windows 交叉构建不被 Apple 发布签名要求阻断。
- ESLint、相关文件 Prettier、Python 安装脚本语法、架构检查和 `git diff --check` 通过。
- 本地已有正式更新归档的根目录为单一 `Lumo.app`，与新增安装前校验的结构兼容。

## 长期自签名方案（本轮更新）

用户选择复用长期自签名证书。已生成并导入独立签名钥匙串，证书为 Lumo Desktop Signing，SHA-1 指纹 `38F6D4452869D92A93ED213543050B8DDE08BF0D`，有效期至 2046-12-08。公开证书和指纹纳入源码，私钥以加密 PKCS#12 保存在仓库外的 0700 私有目录，并另存本机备份。

真实 `codesign` 测试先后签署两个内容不同的应用，确认 CDHash 变化但默认 designated requirement 一致，且两版均满足固定证书与应用标识要求。无需把证书添加为系统全局信任根。测试也验证默认 ad hoc 签名无法满足旧身份，以及篡改文件、错误标识和不同版本更新包被拒绝。

此证书提供长期一致的应用身份，不等于 Apple 公证。从历史 ad hoc 包切换到固定证书包，macOS 可能要求重新确认一次授权。首次授权后跨版本辅助功能 / 录屏保留的完整 TCC 实机验收尚未执行；系统要求的重新确认、管理员策略和用户主动撤销权限仍由 macOS 决定。不得将代码签名校验通过表述为所有 macOS 版本上权限必然永久保留。
