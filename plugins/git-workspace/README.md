# 代码托管

在兼容的 Lumo 桌面端打开「设置 → 插件 → 导入插件」，选择包含 `lumo.plugin.json` 的插件目录并启用。在聊天右侧工具面板打开新标签页，然后在「工具」中选择「代码托管」。面板跟随客户端的浅色、深色、系统和自定义主题。

- **工作区**查看已暂存和未暂存的文件、阅读差异、暂存、取消暂存和提交。支持获取远程引用、快进拉取和普通推送。
- **提交图与比较**查看分支和合并关系、单个提交与第一父提交的差异，以及分支、标签或提交之间的直接比较或合并基点比较。
- **分支与 Stash**支持创建、切换、安全删除已合并分支、快进合并，以及搁置、应用和删除。
- **托管**沿用 GitHub、GitLab、Gitee、自建服务的账号与合并请求。读取时可复用 GitHub CLI 或 Git HTTPS 已有的凭据。手动连接的令牌保存在宿主凭据存储中。会话中已有的合并请求关联可以继续读取。
- **Agent 历史**借鉴 [agent-git](https://github.com/Einsia/agent-git) 的 Git 版本记录思路。默认将 Lumo Agent 已完成任务的运行标识、状态、时间和开始及结束时观测到的 HEAD 写到 `refs/lumo/agent-runs/` 下。记录存储在本地 Git 对象库，不进入普通分支推送，不保存提示词、输出或密钥。可按仓库关闭。并行操作可能改变同一工作区的 HEAD，面板显示的是任务时间段内观测到的变化。

插件自动从当前会话的项目或目录向上查找 Git 根目录。使用「选择仓库」可选已登记的 Lumo 项目或浏览本机目录，也可恢复自动识别。独立的 Git worktree 各自保留工作区与执行历史。

Agent 可以从 `lumo_tools` 搜索 Git 工具，读取状态、提交图和差异。Agent 写操作沿用当前会话的审批模式与仓库范围。自动审批和完全访问可调用 Git 写工具，手动审批模式只提供 Git 读取工具。

## 本地开发与验收

```sh
pnpm --filter @lumo-app/git-workspace build
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib plugin_git::
node scripts/verify-forge-native.mjs
```

原生验收在 macOS 创建临时项目、镜像和裸远程，以实际 Git 引用与工作区内容校对结果。界面设计参考 Damir Sokolovsky 的 [unslop](https://heydamir.design/unslop) 和 UI UX Pro Max。
