# 桌面 Agent 验收工具

交付范围核对（2026-12-29）：Kimi 聊天 #108、连接状态 #111 与独立验收工具 [#112](https://github.com/bubugx/lumo/pull/112) 均已合入主分支。下述脚本及父目录路径修复已随 #112 合入（`d32d87e`），可直接在主分支运行；本页的历史通过结果不表示任意工具请求可以自动放行。

工具仅做验收，不安装或修改全局 CLI、原生账号、默认模型及全局 MCP。运行前在仓库根目录安装项目依赖。

`node scripts/verify-desktop-agent-runtimes.mjs --help` 说明独立 CLI 验收参数。该脚本为官方程序生成临时原生配置，使用本机确定性模型端点，验证 ACP、原生配置、模型请求与重启历史。它不请求真实供应商推理，因此结果不能证明原生账号或真实模型可用。

```sh
LUMO_QA_PI_COMMAND=/path/to/pi LUMO_QA_PI_ACP_COMMAND=/path/to/pi-acp node scripts/verify-desktop-agent-runtimes.mjs pi
LUMO_QA_KIMI_CODE_COMMAND=/path/to/kimi node scripts/verify-desktop-agent-runtimes.mjs kimi-code
```

各 CLI 可用 `LUMO_QA_<AGENT>_COMMAND` 指定；Pi ACP 的命令变量为 `LUMO_QA_PI_ACP_COMMAND`，其伴随 Pi CLI 使用 `LUMO_QA_PI_COMMAND`。模型夹具报告由 `LUMO_DESKTOP_AGENT_EVAL_OUTPUT` 指定，默认写入忽略的 `work/qa/desktop-agent-evaluation`。

`node scripts/verify-desktop-agent-resources.mjs --help` 说明真实资源验收参数。该脚本使用原生已登录账号，会实际请求模型；为所选 Agent 创建临时工作目录和只读 MCP/Skill 随机值探针。只有服务端回执及回答同时匹配才认定 MCP 通过。显式 Skill 和目录发现分别使用新会话验证。Kimi 聊天版不支持注入 MCP，因此其 MCP 项会如实失败；使用 Kimi Code 的完整生产链路验收见对应 Agent 原生测试。

```sh
node scripts/verify-desktop-agent-resources.mjs cline
LUMO_QA_PI_ROAM_APP="/Applications/Pi Roam.app" node scripts/verify-desktop-agent-resources.mjs pi-roam
```

桌面应用支持用户与系统 Applications 目录，或 `LUMO_QA_<AGENT>_APP` 覆盖。桥接脚本仅在选中 Kimi/Pi Roam 时加载；两种生产桥接及独立验收脚本均已合入主分支。结果由 `LUMO_AGENT_RESOURCES_OUTPUT` 指定，默认写入 `work/qa/agent-resources`。macOS 实际验收不代表已完成其他平台客户端验收；Windows 原生验证使用仓库 CI 与 Cargo 回归。

缺少 CLI、安装包、桥接模块或认证时返回非零退出码并记录失败；不会将未完成的验收记为成功。失败证据中的已知凭据值会被替换。自动回归覆盖帮助、命令选择、凭据遮蔽、缺少入口时及时退出、按所选 Agent 延迟加载和前端资源传递。

真实资源脚本仅在当前验收会话的对应步骤中使用唯一的 `allow_once` 自动批准一次：

- MCP 步骤只允许本次注册的随机名称探针调用无参数的 `read_nonce`，并要求匹配已知工具标识及 ACP `other` 标记。
- Skill 步骤只允许已知文件读取工具及 ACP `read` 标记，参数必须指向本次创建的 `SKILL.md` 或 `evidence.txt`。批量读取的每个目标都要通过校验，检查规范路径并拒绝符号链接替换。
- 其他会话、步骤、工具、额外参数、命令执行、目录外文件或无法识别的请求全部取消。工具描述、参数预览和“只读”等自由文本不构成批准依据；不会选择 `allow_always`。不支持的客户端请求返回协议错误。

`results.json` 记录每次权限决定所属步骤与批准/取消结果，不保存权限请求的原始参数。

2026-12-28 本机复验：官方 Pi 经本地模型夹具通过 8 项检查，Cline 通过 9 项，均验证进程重启和原生历史。Cline 的真实原生账号资源验收也通过 MCP 回执、显式 Skill 和目录 Skill 三项。帮助、缺少 CLI、日志脱敏及全量项目测试、检查、构建均通过。移除凭据脱敏后对应回归测试失败。

2026-12-29 权限边界复验：14 项本地脚本测试通过，包括真实 runner 对合法探针批准、对伪装可执行请求取消，以及跨会话、错误标记、越界路径、混合批次、符号链接、错误 MCP 名称和持久授权选项等拒绝边界。原处理器会错误批准伪装请求，对应回归在修复前失败。收紧后重新运行 Cline 真实账号验收，MCP 回执、显式 Skill 和目录 Skill 三项通过，记录到 1 次 MCP 及 3 次 Skill 的单次批准。该复验不代表其他 Agent 或平台已通过。

## 2026-12-29 父目录路径修复复验

#112 已合入的路径修复在 `resolve` 前拒绝原始路径中独立的 `..` 路径段，同时识别正斜杠和反斜杠。其余路径逐项与本次文件白名单、`lstat`、`realpath` 比较；批量中任一项不符合要求时取消整个请求。真实目录符号链接回归证明旧处理会校验白名单文件，却允许原始路径指向另一文件；单文件和批量两项回归在修复前误批准、修复后均取消，并覆盖不存在的目录后接 `..`、相对与绝对路径及两个临时文件。

父目录路径修复后的相关脚本回归共 16 项通过。这次路径复验未重新运行真实账号验收；上文保留的是此前权限边界收紧后的 Cline 真实账号复验，两次记录的范围不同。已合入功能的独立证据见 [Kimi 聊天与旧 CLI 续聊](kimi-chat-2026-12-28.md)、[连接状态与模型缓存](agent-connections-ui-2026-12-28.md)、[Pi ACP 真实账号](pi-acp-mcp-2026-12-28.md)和 [Pi Roam](pi-roam-2026-12-28.md)。
