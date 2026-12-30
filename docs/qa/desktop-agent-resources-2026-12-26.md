# 四个桌面 Agent 的 MCP 与 Skill 实际验收

历史验收记录。后续复验与当前使用边界见[对应指南或新记录](desktop-agent-acceptance-tools.md)；下文保留当日观察结果。

日期：2026-12-26。验收目标：在 Lumo 选择 Hermes Agent、Cline、Kimi、Pi Roam 后，能使用 Lumo 提供的 MCP 和 Skill。

后续结果：Cline 的原生 MCP 配置与本地后端接入已完成，stdio、HTTP、SSE 的生产启动器实测见 [2026-12-27 Cline MCP 验收](cline-mcp-2026-12-27.md)。下文保留 12 月 26 日的原始验收结果。

## 结果

| Agent | 实际运行时 | Lumo 注入的 stdio MCP | 显式选择 Skill | 从目录发现 Skill |
| --- | --- | --- | --- | --- |
| Hermes Agent | hermes-agent 1.1.1 | 通过 | 通过 | 通过 |
| Cline | cline 3.0.77（桌面包 0.0.52） | 未通过：会话创建成功，未调用探针 | 通过 | 通过 |
| Kimi | 聊天桌面包 3.2.35，后台 1.0.24 | 不支持：桥接器拒绝注入 | 通过 | 通过 |
| Pi Roam | 1.10.0 | 不支持：桥接器拒绝注入 | 通过 | 通过 |

当前不能验收为“四个 Agent 的 MCP 和 Skill 全部可用”。本次仅新增验收脚本、测试探针和回归用例，没有补齐或变更三个客户端的 MCP 接入能力。

## 实际调用的证据

- 使用已安装客户端及其现有模型账号，不使用模拟模型回答。Cline 使用已保存的 DeepSeek / `deepseek-v4-flash`；Pi Roam 使用其原生目录中的 `deepseek-flash`；Hermes、Kimi 使用原生账号配置。
- 验收程序沿用当前 Lumo 的 ACP 客户端能力参数、Kimi/Pi Roam 生产桥接脚本，以及前端实际的 `resourceContext`。通过调用与代码回归核对资源传递；未自动操作当前 Lumo 窗口。
- MCP 探针只提供 `read_nonce`。随机值仅存放在临时目录；服务端真实收到 `tools/call` 后写入调用回执。必须同时获得回执和正确回答才通过。
- Hermes 通过 `tool_search` 发现并执行了 `mcp__editor_lumo_resource_probe_…__read_nonce`；回执和回答均验证成功。
- Cline 新建带 MCP 参数的会话成功，但没有执行 `read_nonce`，未产生服务端调用回执，回答不含正确随机值。检查本机 ACP 实现时，`mcpServers` 仅在会话对象中保存，构造原生执行配置时没有传入该列表；本次所测入口不能认定为支持 Lumo MCP 注入。
- Kimi 在 `session/new` 返回 `Kimi 聊天版连接暂不支持外部 MCP 服务器`，并标明 `lumo_resource_probe`。
- Pi Roam 在 `session/new` 返回 `Pi Roam 连接暂不接收 Lumo 注入的 MCP；可在 Pi Roam 中配置原生 MCP。`，并标明 `lumo_resource_probe`。
- Skill 包含 `SKILL.md` 和独立的 `evidence.txt`。显式选择时使用 Lumo 的正文注入方式；目录发现时只提供技能名称和路径，使用全新的原生会话，防止沿用前一轮答案。四个 Agent 均执行文件读取工具并返回依赖文件中的随机值。

结果元数据位于 `work/qa/desktop-agent-resources-20261226/results.json`，不包含账号凭据、模型请求正文或原始客户端日志。

## 自动回归

新增 `apps/desktop/tests/desktop-agent-resources.test.ts`，分别覆盖四个 Agent 的显式选择与目录发现两种情况，确认：

- 当前选择的 Agent ID 原样进入 `run_agent`。
- MCP 配置原样进入 `mcpServers`，前端没有按 Agent 丢弃配置。
- 显式选择的 Skill 正文进入执行指令。
- 启用但未选择的 Skill 以目录路径提供，正文保持按需读取。

相关 6 个测试文件、138 项回归全部通过。桥接器现有的“遇到不支持 MCP 时跳过并继续聊天”用例，只代表降级行为通过；本次实际 MCP 验收要求真实工具调用回执。

完整桌面端测试 196 个文件、1615 项全部通过；新增文件的 ESLint、Prettier、脚本语法检查及 `git diff --check` 通过。Swift 回放测试沿用临时编译缓存目录运行。

## 重跑

从仓库根目录运行；实际验收会启动已安装客户端、连接其现有模型账号，只请求读取临时测试资源：

```sh
node scripts/verify-desktop-agent-resources.mjs hermes cline kimi pi-roam
pnpm --filter @lumo/desktop exec vitest run tests/desktop-agent-resources.test.ts tests/kimi-desktop-bridge.test.ts tests/pi-roam-bridge.test.ts tests/store.test.ts tests/skill-catalog.test.ts tests/mcp-config.test.ts
```

`LUMO_AGENT_RESOURCES_OUTPUT` 可指定结果目录。任何 Agent 的 MCP 或 Skill 未通过时，实际验收脚本返回非零退出码。现有网络受限的沙箱会阻止模型接口和原生本机服务，实际调用需在允许上述连接的本机环境中运行。

本次没有验收 HTTP/SSE/OAuth MCP，也没有验收在各原生客户端中独立配置的 MCP。要达到四个 Agent 均能使用 Lumo MCP 的目标，还需要接通 Cline 的服务配置以及 Kimi、Pi Roam 的 MCP 注入与生命周期管理。
