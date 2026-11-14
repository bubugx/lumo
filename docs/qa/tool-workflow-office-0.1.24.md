# 工具执行、协作回放与办公能力验收

日期：2026-11-12。桌面发布版本 0.1.24；移动端 0.1.13。0.1.23 已公开发布，保持原包不变，0.1.24 收入本批最终 Design 工具说明和界面验收后的客户端代码。

## 本批范围

- 工具面板最大宽度受项目侧栏边界约束；项目名称和箭头共用触发器。
- MCP 可用工具数量与分页清单；Modal 固定头尾、中间滚动。
- 队列编辑移出队列并回填输入框，保留附件；拖动重排、持久化与失败回滚。
- 非 Git 目录和未选项目可执行；任务长度上限 100000。
- 活跃工具浮窗采用主窗口视口镜像；浏览器主面板与浮窗切换不重复导航。
- 正在执行的会话前置，项目排序稳定；最近网页默认五项、按需展开。
- 终端退出显示可操作的中文状态，同槽重新打开；移动端工具组默认折叠。
- 协作回放位于画布下方，支持播放、进度、倍速、回到实时、角色详情和图谱缩放。
- 单 Agent 与团队共享按需工具目录，可创建真正的 DOCX、PPTX、XLSX，并在客户端预览。
- macOS 原生应用操作工具支持界面读取、点击、中文填值、定向快捷键、截图；操作受会话审批与系统权限约束。

## 验收证据

| 验证 | 结果 | 记录 |
| --- | --- | --- |
| TypeScript 与原生契约检查 | 通过 | `work/deploy/tool-fixes-final-check.log` |
| 桌面测试 | 353 通过；整站部署检查时为 355 通过 | `work/deploy/tool-fixes-desktop-test-latest.log`、`work/deploy/tool-fixes-deploy.log` |
| Rust 测试 | 577 通过，35 忽略，0 失败 | `work/deploy/tool-fixes-final-rust-tests.log` |
| 队列、非 Git、MCP 分页 | 通过 | `work/deploy/queue-reorder-tests.log`、`no-git-tests.log`、`mcp-inventory-tests.log` |
| 协作回放 UI | 375/480/1440 宽度、亮暗主题及交互通过 | `work/deploy/workflow-replay-result.json` |
| 移动端生产 UI 与加密中继 | 多角色 103 条历史、默认折叠、图片、变更与队列通过 | `work/deploy/tool-fixes-mobile-ui.log` |
| macOS 原生完整执行回归 | 通过，包含终端退出恢复、真实 PTY、主面板与浮窗切换 | `work/deploy/tool-fixes-terminal-recovery-native.log` |
| 浏览器重复加载 | 首次请求一次；主面板与浮窗切换三轮不增加请求 | `work/deploy/tool-fixes-native-result.json` |
| 真实办公文件渲染 | DOCX/PPTX/XLSX 内容及公式缓存预览通过 | `work/deploy/office-preview-result.json` |
| 正式 Lumo 电脑工具 | TextEdit 中文输入、点击左对齐、保存、截图及独立读回通过 | `work/deploy/computer-tools-installed-result.json` |
| 真实 Codex 办公任务 | 三次 `office_create` 成功，独立查看三个产物预览 | `work/deploy/office-tools-real-agent-result.json` |
| 本机插件更新 | 官方市场完成 AgentPlay 与知识空间更新，三插件有效入口文件与发布包逐字节相符 | `work/deploy/release-0.1.24-local-plugins.json` |

真实 Codex 办公任务会话为 `2531da18-29d1-4586-b82c-e70900b579cd`，产物保留在对应 `~/.lumo/chats/` 目录。模型执行了 `tools_search → tools_load → office_create`，shell 仅用于只读检查文件完整性。独立 UI 验收确认报告中文正文、两页演示及三行两列表格均可预览。

模型随后尝试读取 Lumo 自身界面时，系统拒绝辅助功能访问；此项未计作成功。之前针对 TextEdit 的定向电脑操作有独立成功回执。应用覆盖更新后，macOS 是否继续认可授权取决于系统保存的应用签名身份。

## 发布与本机安装

- 官网、API、管理端与移动网页整站发布：`20261112T152537928Z`，公网健康、认证、市场、加密中继、移动入口与下载检查通过。见 `work/deploy/tool-fixes-public-deployment-verification.log`。
- 0.1.23 四个下载包曾完成公网全量下载及 SHA-256 校验。0.1.24 桌面三个包另行构建、签名与发布，最终记录位于 `work/deploy/release-0.1.24-*`。
- 官网加载动画专项脚本验证的是本地生产构建；公网整站脚本另外验证真实已部署页面，不混淆两者。
- Design 0.3.0、AgentPlay 0.1.2、知识空间 0.1.4 已发布到 npm，并由生产市场提供。
- 本机应用替换保留旧应用备份；插件更新保留启用状态、配置及数据。应用替换不修改会话工作目录和用户凭据。

### 最终发布结果（2026-11-13 凌晨）

- 0.1.24 Apple 芯片版、Intel Mac 版和 Windows x64 版全部重新编译、打包，更新包签名、版本绑定及篡改拒绝检查通过。
- 三个新桌面包已部署到服务器，下载清单与自动更新接口均指向 0.1.24；Android 保持已验收的 0.1.13。
- 公网整站 47 项检查通过，未跳过下载；四个平台均完成实际全量下载、大小及 SHA-256 核验。公网网页各平台下载入口与最新清单一致。
- 本机 `/Applications/Lumo.app` 已安装并启动 0.1.24；可执行文件与发布 ZIP 内文件逐字节一致。旧应用位于 `work/deploy/Lumo-before-0.1.24.app`。
- 重启后现有 10 个会话及模型、资源、角色、Agent、项目、插件配置保留。生产市场已实际加载，三个插件均显示为最新版已安装。AgentPlay 回放地图和知识空间笔记界面均已实际打开。
- 最终汇总：`work/deploy/release-0.1.24-completion.json`；公网报告：`work/deploy/release-0.1.24-public-verification.json`；本机安装报告：`work/deploy/release-0.1.24-local-install.json`。

## 能力边界

办公创建工具提供基础排版，不能代表任意复杂 Office 编辑。旧 DOC/PPT/XLS 需要转换为现代格式。Excel 预览最多 1000 行、100 列，展示公式缓存值，不重新计算公式。电脑操作当前只向 macOS 暴露；本轮 Windows 为交叉编译和签名验证，不声称 Windows 实机验收。下载仍属于预览分发，macOS 尚未 Apple 公证，Android 使用开发签名。

本记录覆盖本批工具、回放、办公与发布工作，不将更早的全部历史目标或其他任务的未验收项标记为完成。
