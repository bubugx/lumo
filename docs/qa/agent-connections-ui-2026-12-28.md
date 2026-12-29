# Agent 检测与连接状态界面验证

日期：2026-12-28。此批从公共底座独立验证，不要求先合入具体 Agent 接入。

界面将“找到桌面应用但缺少连接组件”与可执行连接分开。历史成功的原生对话显示“对话已验证”，同时保留当前检测返回的原生认证状态；未登录、不可用结果不会被历史覆盖。自定义 API、独立账号、错误、取消、空输出与非原生记录不构成默认连接的验证证据。重新检测会失效原生模型缓存。

组件与 Store 回归覆盖启动阻断、模型缓存、持久历史、中英双语和旧 OpenCode/ZCode/Qwen 桌面检测。保留可工作的 OpenCode/Qwen 原有账号按钮位置，缺少运行时的项目同时提供安装及配置操作；Kimi 聊天和 Pi Roam 不提供误导性的独立 CLI 安装按钮。

使用隔离 Chrome 环境和受控内存状态渲染生产 SettingsPage。观察到四种状态文案及预期操作，中英界面均显示正确；320、768、1024、1440 视口未出现页面横向溢出，减少动态效果模式通过，Tab 能聚焦可访问命名按钮。页面无 console error / warning。浏览器验证不等同于原生账号验收，临时测试页面已删除。

全仓检查、全部测试与桌面生产构建通过。单独中英文组件、Store 和既有桌面产品回归均通过。

## 2026-12-29：首次引导详情语言与重新检测存储复验

首次引导缺少连接组件时，说明区和 Agent 卡片的悬停提示通过 `agentStatusText` 复用现有语言映射。组件回归传入 Qwen Code 原生检测已有的“内置 CLI 不可用”和“检测超时”完整详情，分别检查中文与英文说明及 `title`；同时保留无详情时的兜底用例。英文详情用例在修复前失败，修复后通过。原始检测详情不变，缺组件时仍阻止启动和模型发现。

英文组件示例实际传入的中文详情为：

```text
Qwen Code 桌面版的内置 CLI 不可用。请更新桌面版后重新检测，或安装独立 Qwen Code CLI。
```

说明区与悬停提示均显示：

```text
Qwen Code Desktop’s bundled CLI is unavailable. Update the app and scan again, or install the standalone Qwen Code CLI.
```

隔离 Chrome 使用生产 Onboarding、SettingsPage、Store 和模型缓存，仅控制原生 IPC 返回值。英文首次引导与设置页显示相同详情，缺组件时模型发现请求为零。点击设置页的 Recheck 验证真实 `localStorage` 中的 `lumo.agent-model-catalogs.v1`：

- 检测失败：内存和持久缓存均保留 `old-model`。
- 检测成功：内存目录清空，持久缓存键删除。
- 随后的模型发现：内存和持久缓存均写入 `new-model`，不再包含 `old-model`。

Store 回归覆盖相同的成功、失败和重新写入行为。浏览器 console 无错误或警告；此验收不代表真实 Qwen 账号或原生 CLI 接入验证。

![英文首次引导中的 Qwen 完整详情](../assets/agent-connections-20261229/onboarding-qwen-en.png)

![英文设置页中的相同 Qwen 详情](../assets/agent-connections-20261229/settings-qwen-en.png)
