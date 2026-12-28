# 桌面 Agent 运行时基础

默认内置 ACP 配置沿用已有 CLI 优先级；自定义命令、参数和独立账号不被桌面发现替换。
运行时发现统一校验安装标记、执行权限和规范路径，拒绝越出安装根目录的符号链接。
具体桌面运行时由后续各 Agent 的接入扩展候选目录。

探测使用实际启动参数执行 ACP `initialize`，不创建会话或请求模型。
停止任务先发送 `session/cancel`，有限等待共享后台任务结束，再关闭连接。
带有原生桥接标记的子进程得到有限的退出清理时间。

验证：`cargo test --offline --locked --lib desktop_agents`、`cargo test --offline --locked --lib acp`。
