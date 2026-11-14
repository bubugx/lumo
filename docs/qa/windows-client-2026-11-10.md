# Windows 实际客户端与安装闭环

发布前最终续验（2026-11-10）：ZCode 的 CLI 专用源码配方已在 macOS、Linux、Windows 实际原生客户端中完成安装、更新、检测、幂等重放和卸载，三套环境用户配置指纹均保持一致，CLI 版本 0.17.1、确切提交 a9fe401e。macOS 安装/更新为 186815/108825ms；Linux 为 128330/124092ms；Windows 为 701087/451984ms（源码安装较慢，未将其等同于 Agent 会话启动时间）。三个桌面正式包再次重建并通过签名、版本绑定、篡改拒绝及 SHA256 验证。本机正式 0.1.16 已更新并保留 4 个会话、工作区字节一致。原生报告为 `work/agent-install-research/{macos,linux,windows}-zcode-cli-source-result.json`。最新包摘要为 `work/deploy/release-20261110-artifact-audit.json`。npm 登录等待用户网页验证，站点、下载清单、插件目录与更新源尚未切换。

环境是已获许可授权的隔离 Windows 11 Pro ARM64 VM。客户端为实际 ARM64
Tauri/WebView2，在已登录桌面会话启动；跨平台编译本身不计作运行验收。

## 实际发现与修正

1. 标准 Windows 桌面没有 Unix `HOME` 变量，原应用 setup 因而退出。统一
   `user_home::directory` 使用系统目录接口，同时供账号存储、导入、移动
   项目浏览和工作区活动目录使用。验收启动器明确移除 HOME，不用补环境
   变量掩盖产品问题。
2. Windows Node/npm 和 npm Agent 同时安装无扩展名 Unix Shell 入口及
   `.cmd` 入口。命令解析改为优先选择系统 PATHEXT 中可执行的 Windows
   入口，支持绝对地址；无扩展名只有实际 PE 文件可作为回退。
3. canonicalize 的 `\\?\` 本地路径被 cmd.exe 当作不支持的 UNC，偷偷
   退回 C:\Windows。仅对子进程工作目录使用 dunce 的无歧义简化，注册表
   和工作区身份仍保留原规范路径。
4. portable-pty 0.9.0 把 TerminateProcess 非零成功判成失败，反而吞掉真实
   错误。保留 MIT 许可的最小本地补丁修正返回值、传播真实失败并核对已退出
   进程。原生终端关闭不再报告“操作成功”错误。

## 当前证据

- 实际 Windows 后端全量（上述客户端专项前）：480 通过、0 失败、30 明确
  忽略。`work/qa-vms/windows-batched-metadata-full.log`。
- 三项新增 Windows 专项实际执行通过：有空格和 & 路径下的 npm 风格
  Windows shim 解析及运行、真实 ConPTY 终止与重复关闭、cmd 选中目录。
  `work/qa-vms/windows-conpty-shim-focused.log`。
- 实际生产 TerminalPane 渲染、ConPTY 输入/输出和关闭通过。不能用
  JSON 数字字节数组当作终端文本；验收按真实字节解码，并挂载 xterm 响应
  ConPTY 初始化协议。
- 官方 Codex 0.167.0 在 WebView2/生产 IPC 中完成安装、更新、检测、重复
  回执和移除，用户配置指纹保持相同。
  `work/agent-install-research/windows-codex-native-result.json`。
- 首次官方 npm 原生包下载达到验收的 300 秒取消界限；失败和取消记录
  `work/qa-vms/windows-client-shim-fixed.log` 保留。通过明确转发本机已有
  HTTP 代理访问相同官方 npm 源后通过；未换安装源或跳过包校验。

`scripts/verify-windows-client-native.mjs` 只在专用实例、计划任务和 QA
目录内工作，通过 SSH loopback 转发回报结果，不放宽产品 CSP，也不写入
用户的 Agent 凭据或 shell 配置。保留失败时日志和隔离目录用于定位。

## 最终安装修复与补验（2026-11-10）

- OpenCode 官方包校验成功后，Windows 偶发短暂目录占用导致激活 Access Denied。
  目录切换只对系统错误 5/32/33 做最多 8 次的有界重试；失败保留旧代次。
  真实 Windows 无 delete-share 文件锁专项通过（0.22 秒）。
- Cline 主包与平台依赖声明同名 bin，npm 会丢失顶层命令入口。安装后仅在入口
  缺失时对已审核的直接包执行离线、禁生命周期脚本的 npm rebuild，随后仍运行
  实际版本校验。Windows Cline 的安装、更新、检测、重复回执和卸载通过。
- Cline 安装脚本与校验均使用隔离 CLINE_DIR / CLINE_DATA_DIR /
  CLINE_HUB_DISCOVERY_PATH，避免首次启动触碰用户 hub 发现配置。
- DSH / OpenClaude 版本要求由官方 Node 24.22.2 验证。Node 下载摘要对照
  官方 SHASUMS256.txt，Windows Authenticode 验证通过。DSH 较大依赖首下
  曾达到 QA 五分钟取消界限，保留原失败记录；延长 QA 等待后安装与更新通过。
- Claude WinGet 实际安装、更新、检测、幂等重放和卸载通过，版本 2.1.317。
  WinGet 读取 WinINET 系统代理，不读取子进程 HTTP_PROXY。隔离 VM 临时
  使用本机现有代理，验收后已恢复原三个注册表代理值并关闭专用隧道。
  原 0x80072efd 网络连接失败记录继续保留，没有更换安装源。

证据：

- `work/agent-install-research/windows-npm-matrix-native-result.json`
- `work/agent-install-research/windows-npm-final-retry-result.json`
- `work/agent-install-research/windows-npm-long-download-final-result.json`
- `work/agent-install-research/windows-winget-system-proxy-result.json`
- `work/qa-vms/windows-activation-retry-final.log`

Windows 公开检查点恢复仍未开放。以上覆盖实际执行的官方 npm 和 WinGet
方式，不能扩展为所有其他安装脚本、源码方式或 x64 真机已验收。整体发布状态
以最新发布记录为准。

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

Windows 源码方式续验（2026-11-10）：实际 ZCode 安装在长版本目录中检出时报
`Filename too long`，原失败记录保留于
`work/agent-install-research/windows-zcode-source-native-result.json`。安装器现仅在
新创建的自有源码仓库设置 `git config --local core.longpaths true`，不修改全局配置。
修复后的真实 WebView2 / 原生 IPC 安装已进入依赖构建，完整更新、检测与移除尚待结果；
Windows x64 正式包须在验收后重新构建，旧暂存 Windows 包不可作为此修复已包含的证据。

## CLI 源码构建配方范围修正（发布前）

Windows 长路径检出修复后，原配方 `pnpm bootstrap` 又在上游桌面应用的
Electron postinstall 阶段失败。该命令还准备桌面运行时与构建桌面，并非
安装 CLI 所必需。失败证据保留为
`work/agent-install-research/windows-zcode-source-longpaths-result.json`。

新配方保留确切源码提交和 frozen lockfile，通过 pnpm workspace filter
选择 CLI 及其依赖、CLI 工具根目录和根 prepare 所需的 CUA 依赖，随后
执行官方 `pnpm --filter @zcode/cli... build`。不跳过所选依赖的安装脚本，
不修改全局 Git/npm/pnpm 配置。macOS、Linux 和 Windows 实际闭环验收
正在运行；最终报告与发布清单须以本轮完成后的记录为准。

## 最终安装包与源码补验收尾（2026-11-10）

三个桌面包已在 Hermes Windows 启动器改为相对定位配置后再次构建，
最终摘要、签名和源文件摘要以 `work/deploy/release-20261110-artifact-audit.json`
为准。本机正式安装回执为
`work/deploy/release-20261110-local-install-unicode-final.json`：版本 0.1.16，
4 个会话保留，workspace.json 字节不变。

Hermes 的 Windows ARM64 官方源码安装需要 ARM64 C++/Clang、Rust 和静态
OpenSSL。隔离 VM 中已安装微软签名的官方 Build Tools，安装退出码 0。
PowerShell 下载器需要系统代理，vcpkg 的 WinHTTP 下载器需要无协议前缀的
代理地址；QA 工具为该官方工具链显式使用 authority 形式，GitHub API 单独
直连。系统代理的三个值先保存，测试结束恢复；不修改产品网络策略或下载源。

原先带完整 UUID 的 QA 实例目录使 OpenSSL 的 CMake 测试产物路径超过
Windows 编译器的长度限制。Hermes 专项改用更短且仍隔离的 QA 标识，从空白
实例重新安装，不通过修改官方构建脚本、删除编译检查或提高路径上限掩盖问题。
长路径失败报告为 `windows-hermes-long-qa-path-result.json`；最终实际安装、
更新、检测与卸载是否通过，以 `windows-hermes-cli-source-result.json` 为准。

## 最终原生安装验收结果

Hermes 全部依赖与官方启动器生成成功后，发现官方多行 `--version` 使用
CRLF，原通用版本校验拒绝了其中的回车。版本解析现只将 CRLF 规范化为 LF，
继续拒绝独立回车及其他终端控制字符，失败时记录至多 1024 字符的转义预览。
真实 Windows 安装、更新、检测、幂等重放及卸载已全部通过，配置和 PATH
指纹保持一致；临时系统代理和长路径选项均已恢复。最终成功报告的测试模式为
`retained-failed-profile-install-update`，没有将保留失败配置后的恢复测试称作
全新冷安装。

Cursor 的安静 VM 独立复验同样通过，官方版本 2026.11.05-86047df；用户配置
保留。Windows 汇总为 15 个 Agent、16 种已选官方安装方式，见
`work/agent-install-research/windows-cli-official-coverage-result.json`。
最终 Mac 后端 523 通过、0 失败、34 忽略；Windows 的默认 Git 包装入口
两秒捕获预算失败与公开恢复关闭边界仍按前文保留。

最后的三个桌面包已包含版本输出与前置检查修复，分发摘要由最终审计记录确认，
本机安装回执为 `work/deploy/release-20261110-local-install-probe-final.json`。
服务器和客户端更新源仍须等 Figma npm 正式发布及部署流程完成后才能标记成功。
