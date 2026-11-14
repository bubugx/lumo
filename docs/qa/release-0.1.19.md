# Lumo 0.1.19 验收记录

本批在 0.1.18 基础上完成分层会话记忆和包体优化。三个桌面平台使用新版本；官网、管理台、服务端和移动网页重新构建部署。Android 安装包沿用 0.1.11，已发布插件未发生产品代码变更，不重复发布相同 npm 版本。

## 会话记忆

参考 TencentDB Agent Memory 0.3.6 的 L0/L1/L2/L3、提取提示和 RRF 融合设计，采用 Lumo 原生适配，复用已有 SQLite、模型网关及可选本地嵌入。实现原话证据、项目隔离、候选确认、固定/停用/删除、删除指纹、过期剪枝与可视化关系图谱。默认本机收集，不额外请求远程模型；选择分析模型时才发送脱敏文本并可能产生费用。

模型与 Agent 工具只能提出有真实用户原话来源的记忆，推断默认待确认；真实执行摘要来自宿主持久回执。动态召回不改变热连接身份。支持索引充分时有条件精简早期普通历史，当前请求、近期历史和原会话保留。完整结构及边界见 docs/memory-architecture.md。

- 原生记忆专项测试 19 项通过，包括凭据脱敏、来源伪造拒绝、项目与全局范围、候选确认、删除抑制、固定/长期保留、预算及查询上限、真实本机 HTTP 分析网关、连接身份稳定和历史精简条件。
- 浏览器运行生产 MemorySettings，验证关系图谱、证据详情、固定、设置与历史精简开关、搜索、候选接受，浅深色与紧凑窗口无页面溢出。见 work/deploy/memory-ui-result.json 及截图目录。
- 实际 macOS Tauri/WebKit 通过隔离 ACP 进程执行任务，验证真实 CLI 结果收录、stdio MCP 召回、过期来源写入拒绝、图谱来源、配置/固定/删除持久化及原会话保留。默认 900 估算词元预算下，该夹具实际召回 192 估算词元。180ms 的任务耗时仅代表本机测试进程，不代表供应商延迟。见 work/deploy/memory-native-result.json。

## 回归

- pnpm check、pnpm test 通过；桌面 283 项，服务器 24 项通过/1 项环境跳过，插件及共享查看器测试通过。
- Rust 全量库测试 545 项通过、34 项原有测试显式忽略。
- 生产界面 36 项浏览器回归无运行时错误，包括输入法、滚动、队列/目标、原位重试、工具导航、图片、差异、密钥、跨页弹窗及多工具标签。
- 实际 macOS 原生回归验证 PTY 进程、MCP、图片来源、文件差异、HTML CSS/根路径资源/模块、浮窗、小窗手动展开、事件持久回放及五轮 Codex/ACP 切换无历史重复。
- 原生 GLB 解压逐字节一致；实际安装的 0.1.19 界面及 WebGL 模型渲染通过。删除重复 GLB 和未使用 Blender 资源经过实际资源目录核验。

## 构建与发布

包体对照见 docs/qa/bundle-optimization-0.1.19.md；全量原始数值见 work/deploy/bundle-comparison-0.1.19.json。

本机安装保留原 4 个会话，替换应用时 workspace 字节一致，旧应用和配置均有备份。报告 work/deploy/release-0.1.19-local-install.json、work/deploy/release-0.1.19-installed-smoke.json。

最终服务器部署、公开下载文件哈希、更新接口、TLS 和服务健康结果以 work/deploy/release-0.1.19-published.json、work/deploy/release-0.1.19-public-status.json、work/deploy/release-0.1.19-public-verification.json 和 work/deploy/release-0.1.19-site-smoke.json 为准；未产生通过结果前不得视为已经发布。

本批没有新增 Windows 实机 UI 或物理 Android 验收。跨平台安装包和签名校验不替代实际系统中的全部运行行为验证。
