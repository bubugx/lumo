# Skydive 电脑操作

本插件只在后台执行，没有面板、侧栏或工具栏入口。安装并启用后立即生效，无需打开界面。

在 Lumo 工具配置中导入本目录，确认 `computer.control` 权限后启用。需要Lumo 0.1.71+和 macOS；首次使用需向当前 Lumo 应用授予系统辅助功能权限。插件自身不下载可执行文件、不启动外部服务，不需要 API key。

启用后，现有 `computer_apps/snapshot/click/fill/key/activate` 自动优先走原生后台路径。`computer_batch` 接受最多 16 步已知操作，节点 id 来自最近一次快照，执行前重新检查身份，每一步仍遵守会话授权；可以指定 `snapshotBundleId` 在执行后读取界面。返回 `completed`、`failedIndex`、`error` 和 `observation`。不要重试整个失败批次，应先读取界面确认已完成的步骤。

```json
{"steps":[{"action":"fill","id":"快照中的文本框 id","text":"你好"},{"action":"click","id":"同一快照中的按钮 id"}],"snapshotBundleId":"实际应用 bundleId"}
```

原生路径直接访问 NSWorkspace 与 Accessibility，减少每次调用启动 osascript 的开销，并过滤无内容的容器节点、读取更深的控件。点击、填写、进程定向快捷键在后台执行；应用不支持后台操作时，先重新读取界面，再通过 `backend: "computer-use"` 使用原有前台路径，或显式 `computer_activate`；也可停用插件恢复原有 Computer Use。原生激活明确被系统拒绝时会尝试旧接口，并返回 `fallbackReason`。截图沿用宿主的屏幕录制授权与实现。

该实现参考 Freefall 的后台辅助功能、带身份校验的节点表及有序命令执行架构。它使用当前 Agent 规划，不另外部署 Freefall 的 Python planner、语音与 Live 模型。Skydive 是方案名称，此插件并非 OpenAI Skydive 官方产品。

停用或卸载插件即恢复原有单步 Computer Use；现有外部电脑操作 MCP 可继续作为兜底。未知结果的写操作不会自动切换后端重放。

0.1.1 的宿主优化会复用 MCP 传输连接、只读取电脑插件所需的启用元数据，并合并辅助功能的只读属性查询。控件路径和身份仍实时复核；敏感控件在读取值之前排除。权限状态没有 TTL 缓存，写入前会再次检查插件是否启用及任务是否停止，批次失败和重复投递仍使用原有回执规则。上述提速需要包含对应优化代码的客户端构建。
