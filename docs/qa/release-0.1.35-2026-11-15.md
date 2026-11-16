# Lumo 0.1.35 客户端发布验收

日期：2026-11-15。

## 本次发布内容

- Windows 插件市场/下载支持系统代理与系统受信任证书，并分类显示连接错误。
- Codex 长会话恢复仅读取元数据；初始化允许 120 秒、10 秒后提示等待，并支持取消。
- 插件最低客户端版本与能力兼容预检查、安装后的权限引导、显式启用与停用、新增权限更新后重新确认。
- 插件 loading 使用 lumo/ui LoadingOverlay，列表内部居中覆盖，保留刷新前布局。
- 协作规划任务/验收数量及可见进展显示、负责人紧凑规划/调度输出。

用户最终确认：此次 Windows 插件接口故障在浏览器与客户端同时出现，关闭代理后恢复，因此直接原因是代理链路不可用。新版本改进代理兼容和故障提示，不代表能够修复代理服务自身不可达。

## 验证

- 桌面 Vitest：61 文件、397 项通过。
- Agent engine：31 通过、10 个依赖特定环境的场景忽略；新增三项 Codex 恢复回归通过。
- 插件市场 Rust 测试：6 通过（含公网安装）。
- 显式指定公网服务的真实插件安装：1 通过，验证 knowledge-studio、AgentPlay 和部署空间、数据保留和资源重载。
- Windows 原生 x64 程序实际在 Windows ARM64 兼容层执行：系统代理有效/失效/禁用、npm 下载、系统信任证书及不受信任证书拒绝、loopback 绕过均通过。测试配置已恢复。
- 浏览器生产 UI 验证：loading 初次加载居中、刷新不位移、覆盖时列表 inert，以及既有安装弹窗流程通过。
- 原生接口契约与架构检查通过；正式构建包含 TypeScript 检查。
- 详细功能证据：`docs/qa/windows-market-resume-2026-11-15.md`、`docs/qa/team-planning-progress-2026-11-15.md`。

## 发布状态

0.1.35 已成功发布到远程服务器，官网下载与自动更新源均已生效。三个桌面目标使用相同源码指纹 `84dad0fc99462b18ccc8a32a57cf829a8768dbd1a6027cc45c9937fe530406a5`。三平台更新签名、摘要、版本绑定与篡改拒绝检查全部通过；两个 macOS App 的严格代码签名检查通过。

2026-11-15 14:01 UTC 完成线上验收：

- 三个平台的公开安装包均已完整回下载，字节数及 SHA-256 与最终构建产物一致。
- 三个平台均验证 0.1.34 能检测到 0.1.35；当前版本 0.1.35 查询更新返回 204。
- 三个平台自动更新包均已完整回下载，并通过摘要及公开密钥签名验证。
- 官网、健康检查与插件目录接口均返回 200；既有 Android 0.1.15 下载条目保留。

公开安装包：

- [Windows x64](https://lumo.org.cn/downloads/Lumo-0.1.35-windows-x64-fab78e922181.exe)
- [macOS Apple Silicon](https://lumo.org.cn/downloads/Lumo-0.1.35-mac-arm64-12f371a87c00.zip)
- [macOS Intel](https://lumo.org.cn/downloads/Lumo-0.1.35-mac-x64-5ec7125fc092.zip)

构建、签名及线上验收文件位于 `work/releases/0.1.35/`，包括 `download-verification.json`、`update-feed-verification.json` 与 `release-status.json`。

本轮按用户最新要求完成远程发布，未重启或替换本机生产客户端。Windows 网络验证使用 Windows ARM64 上的原生 x64 兼容执行环境，不等同于完整 GUI 安装验收。
