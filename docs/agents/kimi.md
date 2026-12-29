# Kimi 聊天桌面版

**Kimi 聊天桌面版**。macOS 上可直接识别 `~/Applications/Kimi.app` 和 `/Applications/Kimi.app`，复用安装包自带的本地 Agent 与现有登录，无需额外安装 Kimi Code CLI 或 Node.js。请先在 Kimi 中登录并打开一次本地 Agent，然后在 Lumo 点击「重新检测」并刷新模型。模型菜单读取 Kimi 自己的配置，支持文本对话、思考深度、原生续聊、取消和工具操作的逐次权限确认。Lumo 的会话状态独立保存，不会接管 Kimi 应用中正在进行的对话；账号切换请在 Kimi 中完成，随后重新检测。当前已验证 Kimi 3.2.35；此聊天连接不支持自定义 MCP 服务器。若当前会话包含自定义 MCP，Lumo 会提示切换到 Kimi Code。普通文本、Skill 和 Kimi 原生工具仍可使用。

默认 Kimi 连接专用于聊天桌面包，即使本机已有同名 `kimi` CLI 也不会转而启动 Kimi Code。Kimi Code 使用独立入口。升级时，原默认 `kimi acp` 会话中保存的 CLI 线程会自动归入 Kimi Code，同时保留原线程 ID、模型、权限和历史消息；只有 Code CLI 的环境也能继续原线程。保存状态或从宿主快照恢复后，续聊仍使用同一线程。带 `kimi-desktop:` ID 的聊天会话继续使用聊天桌面运行时，新建 Kimi 聊天会话保持独立。

直接启动 Headless Host 也支持旧会话，无需先打开桌面。CLI 或配对设备续聊时，原生准备层会把当前续聊键下的旧 CLI 线程交给 Kimi Code，保留原 `resumeId` 和该连接的环境变量；原 `kimi/...` 键继续作为 Headless 的续聊别名。已有另一个 Code 账号时，也沿用旧连接的账号环境。重试会继续选择 Code，并按原有规则创建新的原生线程。

已明确配置完整 CLI 路径或自定义参数的连接继续使用原配置和线程。桌面状态自动迁移会保留原 CLI 环境变量；如果 Kimi Code 已配置为另一个路径、参数或账号环境，或者目标续聊键已有不同线程，则保留原记录，不合并线程。此类会话可在 Headless 中沿用旧连接续聊；从桌面继续使用时，请为原 Kimi 连接明确配置原 CLI 路径，继续使用原账号。
