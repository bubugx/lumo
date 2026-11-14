# 部署空间 0.1.0 验收

日期：2026-11-14。工作区：Lumo。实现与安装说明：`plugins/deploy/README.md`，设计与边界：`docs/design/deploy-plugin.md`。

## 需求与证据

| 用户要求 | 实现 | 验证 |
| --- | --- | --- |
| 新的部署管理插件供部署工程师使用 | `plugins/deploy`；十项宿主 Agent 工具；部署工程师预设提示更新 | 插件包清单验证、MCP tools/list/call、原生插件导入及调用通过 |
| 服务器连接信息全局保存，不局限会话 | `deployment_servers`、`deployment_environments`；凭据由宿主管理 | 两会话共享目录，重新打开数据库仍可读取；连接密码/私钥不出现在返回值 |
| 会话选择部署环境 | 插件顶部及输入区 DeploymentPicker；独立 bindings 表 | 会话 A/B 绑定隔离，未授权节点调用拒绝；原生 WebKit 实际绑定成功 |
| 构建和管理部署集群 | 多节点环境、阶段、节点职责；deploy_cluster 与 SSH 编排工具 | 不可混入未授权或重复节点；职责配置持久化；远端执行与文件部署通过真实 SSH/SFTP |
| 多系统服务器 | POSIX shell + Windows PowerShell 编码；systemd/Docker/Windows/launchd | macOS OpenSSH 实连；Windows 编码及服务脚本单元覆盖；未使用 Windows 实机验收 |
| 用户提供连接后 Agent 操作服务器、部署和管理服务 | 系统检查、任意授权 Shell/PowerShell、服务操作、文件上传/下载、异步任务查询 | 真实 SSH 系统检查、stdout/stderr、退出码、二进制文件传输通过；不要求预装 Lumo 或宝塔 |
| 参考宝塔的部署管理信息组织，保持现有风格 | 概览、服务器、环境/集群、服务、执行/传输、记录；@lumo/ui 表单/Select/Empty/message | 浅色/深色/390px 浏览器回归；原生 CSP/WebKit 页面及菜单对齐通过 |
| 菜单左对齐 | `.deploy-nav .nav-item` 固定图标、文字列，计数靠右 | Chromium 几何断言及 1280px 原生 WebKit 检查通过 |
| 执行状态可靠 | commandId 去重、失败/退出码、超时/取消、重启中断、重新执行、终态合并 | 普通测试、真实 SSH 失败/取消/超时/大输出/撤销授权、浏览器重试和乱序历史不复活任务测试通过 |

## 最终检查

- 客户端：48 个测试文件，311 项通过；类型检查和生产前端构建通过。
- 部署插件：5 项模型/元数据/状态回归通过。
- 原生部署普通测试：5 项通过；真实 SSH 测试单独显式执行 1 项通过（常规测试中标记 ignored，非遗漏）。
- 真实 SSH 测试包含系统探测、标准输出/错误输出、非零退出、幂等、跨会话拒绝、SFTP 二进制上传下载、取消、超时、超过 512 KiB 输出持续读取、执行中撤销环境授权、指纹改变拒绝连接。
- 原生 WebKit → 实际 PluginHost → Tauri → 实际 SSH 链路通过。独立应用标识，未修改用户现有应用配置。
- 官方市场发布校验测试：五种官方插件均通过，包括新增部署插件的清单、权限和发布验证；没有执行公网发布。
- 标准本地调试客户端已重新构建为 `apps/desktop/src-tauri/target/debug/bundle/macos/Lumo.app`；验收专用内嵌页面已由标准客户端构建替换。该产物是本地调试包，不是已公证的正式安装更新，未替换正在运行的客户端。
- 插件可导入包：`work/deploy-plugin-20261114/lumo-app-deploy-0.1.0.tgz`。`package-verification.json` 记录完整性，已逐字节核对 JS、面板、清单及 README 与当前源码一致。
- 测试用 SSH 监听器已停止、一次性密钥与项目临时文件已清理；正常用户数据与生产服务器未作为测试目标。

截图和日志位于 `work/deploy-plugin-20261114`。概览截图使用演示配置，不代表用户已连接的业务服务器。

## 使用边界

Agent 操作必须位于用户为会话选择的环境内；全局连接/凭据和信任指纹只允许用户面板管理。取消是尽力停止远端进程，未确认停止时保留明确说明。Windows 需要启用 OpenSSH；账号权限、运行时与实际服务状况由远端返回，不虚构已安装或部署成功。用户未提供业务服务器，因此没有在用户生产环境安装 Kubernetes 或部署业务服务；本轮验证使用隔离本机服务。
