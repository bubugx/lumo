# 0.1.16 发布准备

发布前最终续验（2026-11-10）：ZCode 的 CLI 专用源码配方已在 macOS、Linux、Windows 实际原生客户端中完成安装、更新、检测、幂等重放和卸载，三套环境用户配置指纹均保持一致，CLI 版本 0.17.1、确切提交 a9fe401e。macOS 安装/更新为 186815/108825ms；Linux 为 128330/124092ms；Windows 为 701087/451984ms（源码安装较慢，未将其等同于 Agent 会话启动时间）。三个桌面正式包再次重建并通过签名、版本绑定、篡改拒绝及 SHA256 验证。本机正式 0.1.16 已更新并保留 4 个会话、工作区字节一致。原生报告为 `work/agent-install-research/{macos,linux,windows}-zcode-cli-source-result.json`。最新包摘要为 `work/deploy/release-20261110-artifact-audit.json`。npm 登录等待用户网页验证，站点、下载清单、插件目录与更新源尚未切换。

发布前续验（2026-11-10）：ZCode 源码安装已收窄到 CLI 及所需工作区依赖，避免构建无关桌面应用。macOS 实际安装/更新/检测/幂等重放/移除通过，源码 a9fe401e、CLI 0.17.1，用户配置保持不变；Windows 初次安装通过、更新验收进行中；Linux 已补齐测试环境所需 pnpm 后继续验收。三个桌面包再次构建并通过全部更新签名与篡改拒绝检查，最新哈希以 `work/deploy/release-20261110-artifact-audit.json` 为准。本机正式包已再次安装，4 个会话及 workspace.json 字节未变，记录为 `work/deploy/release-20261110-local-install-cli-recipe.json`。设计稿插件本机为 0.1.3；npm 登录链接超时失效，当前没有活跃验证进程，本批公共发布仍未执行。

用户已授权整体任务完成后重新编译、打包客户端，并部署站点、服务端与更新源。本记录表示发布准备，尚未代表公共发布或整体目标完成。

## 2026-11-10 最终重建与本地安装

本段更新取代下方较早的外部状态描述：

- 桌面 0.1.16 三平台与 Android 0.1.11 已按最终产品修复重新构建。
  最新摘要采用 `work/deploy/release-20261110-prepared.json` 与
  `work/deploy/release-20261110-artifact-audit.json`，不要使用旧批次哈希。
- 签名正式 macOS ARM64 包已安装并启动到 `/Applications/Lumo.app`，
  原 4 个会话、选中项和项目保留。备份及安装记录为
  `work/deploy/release-20261110-local-install.json`。本轮 CUA 绑定应用超时，
  不宣称本轮人工逐项界面检查通过，原生专项证据另见对应验收记录。
- 工作区 check/test 通过（桌面 225 项），官网、管理台、移动网页构建通过。
  macOS 完整后端 518 通过/34 忽略，后续安装模块 65 通过/5 忽略；
  Linux 后续安装模块 65 通过/5 忽略。
- Windows 11 ARM64 已安装成功，实际 WebView2、ConPTY 及全部 11 种 npm
  安装方式和 Claude WinGet 闭环通过。原网络/超时失败记录保留；测试 VM
  临时 WinINET 代理配置已恢复。最终后端全量回归正在收尾。
- 服务器连接可用，API/nginx 健康，52GiB 可用；有效免费域名证书至
  2027-02-02，`lumo-certbot.timer` 启用且运行。
- npm 当前未登录，设计稿 0.1.3 尚未发布（registry HTTP 404），需要用户
  完成 npm 身份及正式发布验证。执行分析 0.1.1、知识空间 0.1.3 已公开且
  清单一致，不重复覆盖发布。没有修改或绕过部署脚本的插件一致性预检。
- 公网仍为桌面 0.1.15、Android 0.1.10，尚未部署本批站点/服务端，
  尚未发布新下载清单及更新源。Windows 公开检查点恢复仍关闭，物理 Android、
  Windows x64 真机及两个真实订阅账号的正向额度证据不在此次已验收范围内。

## 本次复核

- 工作区 `pnpm run check`、`pnpm test`、`pnpm run build` 均通过。桌面 201 项通过；服务端 24 项通过，1 项 Redis 环境用例跳过。日志为 `work/final-release-{check,test,build}-20261109.log`。
- 官网生产构建的首次/再次加载均使用 loading，不显示过渡大图；WebGL 不可用时降级，使用指南在桌面及手机宽度下通过。日志 `work/final-website-20261109.log`。
- 移动端实际生产 Web 导出与隔离加密中继通过附件、执行详情、图片预览、文件变更、队列编辑/删除/引导和群聊控制验收。另通过 Android Connection 的持久配对、掉线及前后台重连、主动解绑；该项使用受控 SecureStore 边界，不冒充 Android 真机运行。日志 `work/final-mobile-{features,persistence}-20261109.log`。
- 右侧群聊工作流生产组件通过 Chrome 验收；当前阶段没有新修改调度代码。日志 `work/final-team-workflow-20261109.log`，原生 macOS/Linux 证据沿用既有专项记录。
- 设计稿 `0.1.3` 的实际 npm 打包产物通过 WebKit、安装/权限/存储、预览、交互标注和真实 MCP 子进程验收。设计 API 响应使用夹具，没有宣称真实令牌的在线设计读取通过。日志 `work/final-figma-native-20261109.log`、结果 `work/figma-plugin-native.json`。
- 执行分析 `0.1.1` 包内容校验通过，精确文件清单内无 Python 运行依赖；本地构建与已发布包的清单一致。日志 `work/final-agentplay-package-20261109.log`。

## 安装包与说明

桌面保持本批尚未公开的 `0.1.16`；移动端递增为 `0.1.11` / Android versionCode 11，以保证可覆盖已发布的 `0.1.10`。Android 安装包的签名证书 SHA-256 与线上旧包一致；仍为此前已明确的开发预览签名，不是应用商店分发签名。

客户端更新说明移至 `docs/releases/0.1.16.json`，签名暂存脚本要求版本相符且说明非空，每次暂存刷新当前版本说明，避免继续沿用 0.1.15 的旧文案。安装包最终摘要及签名验证见本批机器报告。

本次四种分发包均已构建并暂存：macOS ARM64/Intel 和 Windows x64 为 0.1.16，Android 为 0.1.11。三个桌面更新包通过实际字节摘要、更新器签名、版本绑定及篡改拒绝校验；这不代表 Windows Authenticode 签名或原生运行验收。最终逐项摘要、包路径、源文件指纹和未发布状态保存在 `work/deploy/release-preparation-20261109.json`，独立签名结果为 `work/deploy/client-signatures-20261109.json`。

## 外部状态与剩余边界

服务器 SSH 已通过用户此前提供的凭据自行恢复，未再次要求用户建立连接。只读确认当前 `/opt/lumo/current` 为 `20261105T163856773Z`，API 容器健康；公开桌面仍为 `0.1.15`，Android 为 `0.1.10`。

npm 核验知识空间 `0.1.3`、执行分析 `0.1.1` 的发布清单与本地深比较一致。设计稿 `0.1.3` 尚未公开，npm 登录已成功，当前等待 npm 单独要求的发布验证；上一个短期发布链接 E404 已记录并更换。没有为避免验证而更改注册源或凭据策略。

本地 Windows 安装许可已获用户明确同意，安装器已启动，正处理虚拟 TPM/存储兼容；未完成 Windows 安装或将交叉编译算作原生验收。Windows 公开检查点恢复入口仍关闭，实际恢复、安装管理/WinGet 等矩阵仍未完成；其他安装备选方式和真实订阅账号的正向额度证据按总体跟踪文档保留。用户已暂缓远端代码托管写验收。

本批没有激活服务端部署、发布客户端更新源或替换 `/Applications/Lumo.app`。Windows 许可已明确取得；npm 正式发布验证和 Windows 产品运行验收均以实际结果为准。

## 最终 Windows 后端回归说明

最终未优化后端全量为 **483 通过、1 失败、30 明确忽略**。唯一失败是
千文件捕获的两秒性能预算，普通 Git for Windows cmd 包装入口下复验仍超时；
优化 Rust 测试程序后也超时，不能把原因归结于 Rust 调试构建。

改用同一官方 PortableGit ARM64 包中的 `clangarm64/bin/git.exe`，
原测试及原两秒期限通过，实测冷 1990ms、热 1479ms。只调整测试子进程 PATH，
没有改用户系统 PATH、关闭防护、放宽期限或更改产品捕获逻辑。冷启动余量很小，
普通包装入口的失败记录保留，**不能写成最终默认环境全量零失败**。
Windows 公开检查点恢复继续关闭；macOS/Linux 的公开能力及既有验收范围不变。

日志：`work/qa-vms/windows-release-final-full.log`、
`work/qa-vms/windows-optimized-thousand-file-performance.log`、
`work/qa-vms/windows-direct-git-thousand-file-performance.log`。
