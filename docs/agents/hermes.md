# Hermes Agent 桌面版

macOS 默认配置先查找已有独立 `hermes acp` CLI；没有时检查 `~/Applications/Hermes Agent.app` 和 `/Applications/Hermes Agent.app` 的内置运行时。
兼容的桌面版无需另装 Python。仅连接远程服务的桌面安装不能替代本地 Agent。

任务收件箱自动选角复用同一套桌面运行时可用性判断：默认 Hermes 配置在只有有效桌面包时也可入选；内置入口缺失或不可执行时会排除该候选，已有独立 CLI 仍可使用。自定义命令、参数或实例不会回退到桌面内置运行时。

复用桌面运行时时，设置与原生桌面一致的 `HERMES_RUNTIME_DIR`，保留用户显式覆盖的工具目录。
探测只执行 ACP 初始化；模型、账号与首次对话需要另行验证。

若恢复时 Hermes 返回后台忙碌，Lumo 会提示确认上一轮任务已经停止，或新建会话。
停止任务沿用公共 ACP 取消流程，先取消后台工作再关闭 viewer。

回归：`cargo test --offline --locked --lib hermes`。
本机只读验证：`cargo test --offline --locked --lib installed_hermes_desktop_uses_the_same_entry_for_detection_and_launch -- --ignored --nocapture`。
