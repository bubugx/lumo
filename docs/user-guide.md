# Lumo 使用指南

在一个工作台里和 AI 助手处理资料、做任务、核对成果。先在电脑上完成一项工作，再按需接入角色、插件或手机。项目文件保存在执行电脑，模型和外部工具按任务需要收到相关内容。

<!-- chapter: install -->
## 安装与连接 Agent
<!-- keywords: 下载 安装包 首次启动 新手 开始设置 登录 无法启动 macOS Windows Linux 连接不上 setup -->

装好桌面端并连接一个 Agent，就可以进入工作台发送消息。这里的 Agent 是帮你读资料、用工具和做任务的 AI 助手。

### 下载安装 <!-- download -->

1. 打开[下载页](https://lumo.org.cn/download)，选择系统和处理器对应的桌面安装包。Mac 可在「关于本机」查看芯片，Windows 可在「设置 → 系统 → 关于」查看系统类型。下载前留意按钮下方标注的版本号和是否标有「预览版」；如需其他版本，也可从 [GitHub Releases](https://github.com/bubugx/lumo/releases/latest) 下载最新正式版安装包。
2. macOS 按安装窗口提示把 Lumo 拖入「应用程序」，然后双击打开。Windows 双击下载的 `.exe` 按安装向导完成安装，默认装到当前用户的 `%LOCALAPPDATA%\Lumo`（可在向导中修改，无需管理员权限）。安装完成页默认勾选「运行 Lumo」和「创建桌面快捷方式」，点击「完成」会直接启动 Lumo，也可以稍后从开始菜单或桌面快捷方式打开。Windows 安装包目前未附带代码签名，若个别系统弹出 SmartScreen 提示，请核对下载来源后选择「更多信息 → 仍要运行」。Linux 请使用下载页提供的对应版本和格式。
3. 目前桌面端首次启动会直接进入主工作台，并在底部输入框旁自动检测、选用本机已有的 Agent（可在该选择器中切换 Agent、账号和模型），不会自动弹出引导页。如需打开连接向导（包括「安装并连接」「我已有 API Key」「A2A Agent」），打开「设置 → 通用」（左上角「Lumo → 设置…」或左下角齿轮图标），向下滚动到底部的「开始使用 Lumo」，点击「开始设置」。

[![Lumo 连接 Agent 的引导页（从「设置 → 通用 → 开始设置」打开）](assets/user-guide/first-start.webp)](assets/user-guide/first-start.webp)

*在引导页选择要用的 Agent，确认下方的账号和模型后点击「进入工作台」；只想先浏览可点右上角「暂时跳过」。*

### 选择一种连接方式 <!-- connect -->

- **已有 Agent 账号**。沿用本机已有登录，或按提示登录。例如用已配置好的 Codex 或 Claude Code。
- **只有模型密钥**。选择「我已有 API Key」，按向导填写服务商提供的地址、模型与密钥，选择兼容的执行器。
- **使用别人部署的 AI 助手**。收到服务地址或 Agent Card 时，查看 [A2A 接入](https://lumo.org.cn/docs/guide/a2a)。
- **以前用过其他 Agent**。在「从 Agent 导入」中预览并勾选历史会话、技能、规则和工具配置。资源会复制到 Lumo，来源仍可继续使用。

**验证连接**。进入工作台后发送一条短消息，收到答复就可以[做第一个任务](https://lumo.org.cn/docs/guide/first-task)。无法发送时，查看[找不到 Agent 或模型无法回复](https://lumo.org.cn/docs/guide/troubleshooting#agent)。

### 桌面 Agent 与独立 CLI <!-- desktop-agents -->

先确认连接的是哪一种原生客户端，再选择模型与外部工具。Kimi Code 与 Kimi 聊天桌面版、Pi Roam 与 Pi (ACP) 使用不同入口和账号配置，不能互相代替。

| 连接 | 准备方式 | MCP 与资源范围 |
| --- | --- | --- |
| Cline | 优先使用 `cline --acp`；macOS 也可复用 Cline 桌面包内置 CLI，在 Cline 中配置供应商账号 | 支持 stdio、Streamable HTTP、SSE；当前会话配置与原生配置合并，原文件不改写 |
| Hermes Agent | 优先使用 `hermes acp`；macOS 兼容桌面包可复用内置入口，无需另装 Python | 按原生 ACP 声明提供资源能力，不能据此保证任意版本的全部 MCP 传输均已实测 |
| Kimi 聊天桌面版 | macOS 安装完整 Kimi 聊天包，先在其中登录并打开本地 Agent，再回到 Lumo 重新检测和刷新模型；不需要 Kimi Code CLI | 支持文本、Skill 和原生工具，不支持自定义 MCP；需要 MCP 时选择 Kimi Code |
| Kimi Code | 使用官方 `kimi acp`，已有 `~/.kimi-code/bin/kimi` 时可直接检测；首次使用先完成 Code 登录 | 支持 stdio、HTTP、SSE MCP 和 Skill；这是独立 CLI 的能力，不代表 Kimi 聊天版的能力 |
| Pi Roam | 打开官方桌面版并配置模型、保持默认本地服务运行；也可使用官方 `pi-roam` CLI | 当前私有会话支持 stdio、HTTP、SSE MCP，调用需经 Lumo 逐次确认 |
| Pi (ACP) | 使用 `pi-acp` 适配器、官方 npm 安装的 Pi CLI 及 Node.js | 无自定义参数、无独立账号实例的兼容入口通过私有扩展注册会话级 MCP；自定义连接保留原行为 |

Cline 与 Hermes 默认配置会检查 macOS 的 `~/Applications` 和 `/Applications`。Cline 还提供 Windows 默认安装目录与 Linux 系统入口的候选发现，但这些平台的桌面包仍需对应系统实机验证。客户端安装在其他位置时，在「配置」中填写兼容 Agent 的完整路径和原协议参数，不要填写 GUI 主程序。已配置的自定义命令、参数和账号实例不会被自动替换。

Cline 的模型菜单按原生供应商显示模型，使用所选供应商的凭据；密钥仅传给 Agent 子进程，不复制到 Lumo 配置。修改供应商后重新检测并刷新模型；已有会话的旧模型选择需要重新确认。模型目录、额度和访问权限由原生客户端及供应商决定，详见 [Cline 指南](https://github.com/bubugx/lumo/blob/main/docs/agents/cline.md)。

Kimi 聊天连接使用聊天桌面包，Kimi Code 使用独立的 `kimi acp`。旧默认 CLI 会话升级后归入 Kimi Code，保留原线程和账号环境；直接启动 Headless Host 也可续聊，无需先打开桌面。显式配置和迁移冲突的处理见 [Kimi 使用与升级指南](https://github.com/bubugx/lumo/blob/main/docs/agents/kimi.md)。

Pi Roam 与 Pi (ACP) 的 MCP 路径各自独立，不修改全局 MCP 或登录配置。Pi Roam 的原生工具交互由 Pi Roam 管理，Lumo 注入的 MCP 则由 Lumo 确认；关闭 Lumo 连接会清理自身的临时 MCP，不停止共享后台。具体支持版本和已测路径见 [Pi Roam 指南](https://github.com/bubugx/lumo/blob/main/docs/agents/pi-roam.md)及 [Pi (ACP) 指南](https://github.com/bubugx/lumo/blob/main/docs/agents/pi-acp.md)。

检测成功只表示找到兼容入口，不能替代登录或真实模型验收。先在对应客户端完成账号配置，再发送短消息验证；需要 MCP 时还应确认实际工具回执。已有 macOS 账号的实测结果不代表其他账号、客户端版本或系统都已通过。缺少兼容运行时时按安装管理提示处理；安装工具与登录账号是两个步骤。

首次引导与设置页会保留已找到但缺少连接组件的 Agent，并显示补齐方式；组件就绪前不能开始任务，也不会加载模型。默认原生账号成功完成对话后，可显示「对话已验证」，表示已有成功记录；当前检测明确返回未登录或不可用时，仍优先显示当前结果。点击「重新检测」成功后会清除旧的内存和持久模型缓存，随后刷新模型重新读取目录；检测失败时保留已有目录。

### 调整语言与外观 <!-- appearance -->

打开桌面端「设置 → 通用」（菜单栏「Lumo → 设置…」或左下角齿轮图标）。在「界面语言」中选择简体中文、English 或跟随系统，在「外观」中选择亮色、暗色、跟随系统或自定义。切换界面语言会保留原来的会话内容。

![桌面通用设置里的界面语言与外观](../apps/web/public/captures/settings-zh-CN-light.webp)

<!-- chapter: first-task -->
## 完成第一个任务
<!-- keywords: 入门 教程 怎么用 第一次 体验示例 新建会话 工作台 审批 结果 批准 Markdown -->

跟着这篇做完，你会得到一份可以打开的待办清单，并知道在哪里查看执行状态、审批请求和文件。开始前请先[连接一个 Agent](https://lumo.org.cn/docs/guide/install#connect)。

### 发出第一条指令 <!-- send -->

1. 在工作台点「体验示例」，或新建会话并输入自己的任务。体验示例自带独立目录，暂时可以不建项目。
2. 在输入框附近确认 Agent 和模型。第一次使用可选择「请求批准」，遇到需要授权的操作，先看清工具、文件路径和影响范围。
3. 点发送。例如输入「把下面三条活动安排整理成一份 Markdown 待办清单。分成会前、会中、会后，保存为活动待办.md。」

### 检查交付结果 <!-- review -->

> **从交办到验收**
>
> 1. **交代任务**\
>    写清目的和需要的文件格式。
> 2. **处理确认**\
>    在会话里回复提问或审批。
> 3. **检查成果**\
>    打开实际文件，核对内容和位置。

[![桌面工作台中间是会话，右边是实际生成的 Markdown 文件预览](assets/user-guide/workbench.webp)](assets/user-guide/workbench.webp)

*执行结束后可从会话里的成果入口查看文件，右侧是实际文件的预览。*

核对文件内容和保存位置，需要改动时在原会话告诉 Agent 要改哪些条目。体验示例可直接点「打开成果」或「打开所在目录」。点击开始后会使用所选供应商的额度。

<!-- chapter: headless -->
## Headless Host 与命令行
<!-- keywords: Linux 安装 Headless Host CLI 终端 无界面 systemd Ubuntu Debian Fedora AppImage 命令 模型切换 远程配对 -->

Lumo 对同一个数据目录只启动一个实例。你可以打开桌面窗口，也可以在服务器上让它在后台常驻。项目、会话、任务队列、Agent 和模型配置由同一个实例管理。已配对手机和其他电脑使用原来的入口。

### 安装 CLI <!-- install-cli -->

自 `0.4.1` 起的桌面正式版随附 Headless CLI。先运行 `lumo --version` 和 `lumo --help` 确认安装版本及 `host`、`connect` 命令。[下载正式版](https://lumo.org.cn/download)

- **macOS** 将 Lumo 安装到「应用程序」，打开一次以注册 `~/.local/bin/lumo`，然后重新打开终端。用 `type -a lumo` 确认 PATH 中先找到哪个版本，也可直接运行 `/Applications/Lumo.app/Contents/MacOS/lumo`。
- **Windows** 安装器会自动为当前用户注册 `lumo`。安装完成后，从开始菜单重新打开 PowerShell 或命令提示符（已打开的旧终端不会自动更新 PATH），用 `where.exe lumo` 确认入口。也可直接运行安装目录中的 `cli\lumo.exe`（默认 `%LOCALAPPDATA%\Lumo\cli\lumo.exe`）。
- **Linux** 运行 `uname -m` 查看架构，`x86_64` 选 x86-64，`aarch64` 选 ARM64。在图形桌面上使用 AppImage，0.4.4 起以 Ubuntu 22.04 为兼容基线。无桌面环境使用独立 Server，需要 Ubuntu 24.04 或 glibc 2.39 及以上的兼容系统。[Linux 下载页](https://lumo.org.cn/download?platform=linux-x64) · [Linux Server 指南](headless-host-linux.md)

在 Linux 图形会话中，用下载的文件名替换 `FILE.AppImage`。省略参数会打开桌面。在本章后续命令中，可用 AppImage 文件路径代替 `lumo`。

```sh
chmod +x ./FILE.AppImage
./FILE.AppImage
# 在另一个终端连接桌面实例
./FILE.AppImage --help
./FILE.AppImage connect
./FILE.AppImage host status --json
```

如果系统缺少 FUSE，可以用 `APPIMAGE_EXTRACT_AND_RUN=1 ./FILE.AppImage` 解包启动。运行 CLI 子命令时也可以使用同一前缀。

若希望在 PATH 中使用便携桌面包的 CLI，可将 AppImage 安装为 `lumo`。如果同一账户也安装了独立 Server，请先用 `command -v lumo` 核对所用入口。

```sh
install -D -m 755 ./FILE.AppImage ~/.local/bin/lumo
export PATH="$HOME/.local/bin:$PATH"
lumo --help
```

独立 Server 的 `.deb` 包包含 systemd 用户服务，可在 Ubuntu 24.04 或兼容系统上用 `apt` 安装。以下示例均使用实际下载的文件名。

```sh
sudo apt install ./lumo-server_VERSION_ARCH.deb
lumo host start
lumo host status --json
```

若下载的是 `tar.gz`，将示例文件名替换为实际下载的文件名。

```sh
tar -xzf lumo-server_VERSION_ARCH.tar.gz
install -D -m 755 lumo ~/.local/bin/lumo
export PATH="$HOME/.local/bin:$PATH"
lumo --version
```

### 启动、提交任务与查看状态 <!-- commands -->

`0.4.0-beta` 使用 `lumo connect` 检查连接，用 `lumo chat --project .` 进入会话。以下示例中的无参数交互、`connect --session` 和 `connect --status` 从 `0.4.1-beta` 开始支持。

`lumo` 在当前目录进入终端会话，按需启动后台 Host。`lumo connect` 进入已运行的本机 Host。会话内输入 `/help` 查看命令，`/sessions` 查看可恢复的会话，`/exit` 退出终端交互。Host 会继续运行。只启动后台服务时，使用 `lumo host start`。Linux 独立 Server 也可通过已配对的桌面、手机客户端操作。

```sh
lumo host start
lumo connect                # 打开终端会话，输入 /exit 返回命令行
lumo connect --status       # 检查连接并退出
lumo host status --json     # 查看 PID 和窗口状态
lumo run --help
lumo run --project /srv/repos/app --agent codex --json "总结项目 README"
lumo host stop
```

![终端实测的 Headless Host 启动、状态与停止命令](assets/user-guide/headless-cli.png)

脚本可用 `lumo run --fail-on-error --project . --json "检查当前改动"`。等待任务时，失败、中断或取消会返回退出码 1，任务记录仍写入标准输出。等待审批、等待输入和暂停仍需检查 `status`。省略该选项时沿用原有退出码。使用 `--follow false` 或提交循环任务时，退出码只反映提交结果。

`host status --json` 和 `connect --json` 返回版本、进程 ID、工作台准备状态和窗口可见性。`lumo serve` 在当前终端运行服务，已有实例时显示状态。`run` 会登记尚未加入的本机项目目录，默认等待任务进入完成、失败或待审批等状态，再返回任务记录。读取 `status` 和 `result` 判断结果。加 `--follow false --json` 可立即取得包含 `sessionId`、`runId` 的提交回执。

先在执行机器安装或配置 Agent。独立 Server 可运行 `lumo host agent discover`，查找同一系统账户的 PATH 中已安装的 Codex 和 Claude Code。CLI 的 `--agent` 选择执行器，省略时使用 Host 返回的首个 Agent。模型默认沿用执行器配置，可用 `--model` 指定原生模型 ID，或用 `--profile` 选择已保存的自定义模型。`lumo host catalog` 列出项目、Agent 和自定义模型配置的 ID。

`lumo host composer --workspace PROJECT_ID --agent AGENT_ID` 列出该项目的自定义命令和可引用项。提交任务时可直接输入 `/命令 参数`，重复使用 `--resource` 引用已保存的规则、Skill、知识库或 MCP，也可用 `--role` 指定一个已保存的角色，并沿用该角色的执行器和模型配置。

Host 会重新扫描项目和共享资源目录，并保留已保存资源的启停状态。CLI 可用 `--resource file:README.md` 引用项目文件，或用 `--resource directory:docs` 引用目录。手机端通过 `@` 选择这些引用，文件会按桌面附件的方式复制到会话资料目录。手机可使用原有的引用和附件按钮发送内容。

### 多轮终端会话与持续任务 <!-- conversations -->

```sh
lumo chat --project /srv/repos/app --agent codex
lumo host sessions --json
lumo host tasks --json
lumo chat --session SESSION_ID
lumo run --session SESSION_ID --model MODEL_ID "继续验收"
lumo host history SESSION_ID
```

`chat` 是逐行交互式终端会话。输入 `/help` 查看命令，`/new` 新建会话，`/open SESSION_ID` 恢复会话，`/model` 查看模型列表，`/model MODEL_ID` 切换原生模型，`/model default` 恢复默认，`/profile PROFILE_ID` 选用自定义模型，`/account` 和 `/effort` 可调整账号与思考深度。用 `/refs` 查看引用和项目命令，`/use 引用ID` 为下一条消息添加引用。任务等待审批时，先用 `/status` 查看具体审批 ID，再用 `/approve APPROVAL_ID yes` 或 `no` 回应。

`/goal 目标` 创建单 Agent 持续目标，`/loop 5m 任务` 创建定时循环（10 秒至 24 小时）。循环提交后立即返回回执。用 `lumo host task-status RUN_ID` 查询状态，用 `lumo host cancel TASK_ID` 暂停、`lumo host resume TASK_ID` 继续，`lumo host end TASK_ID` 结束持续任务。在 `chat` 中可用 `/cancel`、`/resume`、`/end`。

### 管家和角色协作 <!-- execution-modes -->

```sh
lumo run --project /srv/repos/app --mode assistant "整理待办并派发项目任务"
lumo run --project /srv/repos/app --mode team "安排开发和独立复核"
lumo host work SESSION_ID
lumo host guide TASK_ID "补充验收要求"
```

桌面运行时和独立 Server 均支持管家委派与角色协作，使用执行端已保存的模型、Agent 与角色配置。手机通过底栏「管家」进入管家会话，通过会话模式菜单选择「单 Agent」或「角色协作」。消息、模型切换、子任务、团队阶段和审批都通过原有会话交互。CLI 提交的任务也可通过本机终端审批。

配对后，在桌面「定时任务」选择 Server，或在手机「任务 → 定时任务」创建计划。计划按 Server 的本地时区运行，关闭客户端后仍会执行。执行结果可在计划详情中查看，也可以把后续工作提案送到任务收件箱。

### 在 Linux 服务器上常驻 <!-- systemd -->

安装 Lumo Server DEB 后，以拥有项目和 Agent 配置的普通用户运行以下命令。使用 `systemctl --user stop lumo-headless-host.service` 停止服务。

```sh
systemctl --user daemon-reload
systemctl --user enable --now lumo-headless-host.service
lumo host status --json
journalctl --user -u lumo-headless-host.service -f
```

如需在退出 SSH 后继续运行，并随系统启动，请让管理员为该账户执行 `sudo loginctl enable-linger 用户名`。

### 从客户端连接后台 Host <!-- remote -->

Linux 独立 Server 可在终端运行 `lumo host pair create --kind desktop --server https://your-lumo-service.example`，在操作端的「添加电脑」粘贴配对码。手机使用 `--kind mobile --json` 生成邀请，打开返回的 `link` 或扫描包含该链接的二维码。客户端打开邀请后，在 Server 运行 `lumo host pair approve INVITATION_ID` 确认。

首次配对时，在执行电脑打开「设置 → 设备与协作」，开启「允许远程协作」。手机扫描「移动端连接」中的二维码。另一台电脑可在「电脑连接与协作 → 电脑配对」复制目标端配对串，再到操作端点「添加电脑」粘贴。两种方式都需要在执行电脑上确认首次配对。

配对后，执行电脑只需保持 Lumo 运行。客户端通过原有中继连接同一台电脑，照常选择或添加项目、打开会话、发送消息、处理审批和查看成果。窗口隐藏时，远程会话继续运行。实际桌面控屏仍由设备的图形会话和授权设置决定。

- [手机和电脑配对](https://lumo.org.cn/docs/guide/mobile)
- [多电脑协作](https://lumo.org.cn/docs/guide/multi-computer)

<!-- chapter: workbench -->
## 项目、会话与成果
<!-- keywords: 工作台 目录 文件 导入 历史 附件 预览 Office Word Excel PPT PDF 终端 浏览器 记忆 回退 撤销 -->

用项目把同一件事的会话、任务和资料放在一起。例如为每月活动建一个项目，再关联活动资料所在的目录。

### 整理项目与资料 <!-- projects -->

1. 从侧栏添加项目，填写项目名并按需「添加目录」。也可把本机文件或文件夹拖入关联区域。
2. 新建会话时选项目和工作目录。未关联目录时，Lumo 使用自己的项目数据目录。
3. 日后可右键项目选择「编辑项目」来改名或调整目录。移除目录关联会保留电脑上的原文件。

[![编辑项目窗口中的项目名称和关联目录列表](assets/user-guide/project-editor.webp)](assets/user-guide/project-editor.webp)

*一个项目可关联多个目录，开始会话时选本次工作的目录。*

### 查看过程和文件 <!-- files -->

- **对话中补充要求**。普通任务运行时，新消息可排队，在输入框上方编辑、删除或提前发送。
- **预览与整理文件**。右侧工作台可查看文件、变更、终端、网页及插件。选择文件可直接预览。
- **回退工作**。支持回退的会话可查看「检查点」，确认恢复范围后恢复文件与对应的 Agent 上下文。macOS、Linux 和 Windows 均支持联合恢复。Windows 仅支持本地固定 NTFS 卷上的 Git 工作区，升级前未登记的任务不能回退。先关闭同一项目的终端、旧版客户端及其他写入程序，再检查恢复条件。

### 办公文件与电脑应用 <!-- office -->

可直接交办「把活动计划整理成一份能编辑的 Word 文档」或「做成带公式的 Excel 表格」，再检查实际生成的文件。工作台也能预览 PowerPoint、PDF、Markdown、图片和音视频。Excel 预览显示已保存的公式结果。

macOS 的电脑应用工具可读取已打开应用的界面、点击控件、输入文字或截图。首次使用时，在系统的「隐私与安全性」中为 Lumo 打开辅助功能与屏幕录制，再回到会话按需批准操作。

### 查看会话记忆与存储 <!-- memory -->

「设置 → Agent 与协作 → 会话记忆」可查看已记住的偏好和项目约定，沿来源找到原会话，或固定、停用和删除记录。可分别控制自动收集和 Agent 召回。想清理占用时，在「存储空间」先查看文件和会话来源，再确认清理。[数据位置说明](https://github.com/bubugx/lumo/blob/main/docs/data-storage.md)

<!-- chapter: tasks -->
## 任务管理与验收
<!-- keywords: 任务中心 收件箱 看板 队列 工单 归档 派发 待办 返工 依赖 进度 审核 -->

把需要独立跟踪的工作放进「任务」。适合跟踪进度、安排给执行人、保留交付记录，或先完成一项再开始下一项。

需要把任务交给另一位团队成员时，参见[团队任务管理与分派（Beta）](https://lumo.org.cn/docs/guide/team-tasks)。

### 建立并安排一项任务 <!-- create -->

1. 从侧栏打开「任务」，点「新建任务」。已聊清楚的工作也可以从会话的操作菜单登记为任务。
2. 填写名称、项目、要交付的成果与验收条件。例如「更新活动报名表，添加饮食偏好，给我一份更新后的表格」。
3. 选择队列并按任务需要设置依赖、执行 Agent 或角色，再启动执行。任务详情可打开关联会话，处理同一项工作的提问和审批。

[![Lumo 任务看板展示分栏、任务卡片和任务详情](assets/user-guide/task-board.webp)](assets/user-guide/task-board.webp)

*点击任务卡片打开详情，从那里查看执行记录与成果。*

### 跟进和验收 <!-- accept -->

> **任务如何流转**
>
> 1. **登记任务**\
>    选项目并写好验收条件。
> 2. **开始执行**\
>    指定执行方式并跟进状态。
> 3. **检查交付**\
>    打开文件或链接逐项核对。
> 4. **作出决定**\
>    通过验收，或写明返工要求。

遇到「待审核」，打开任务详情，按验收条件检查文件、记录或链接。通过后标为完成，需要修正时填写返工要求。可以按业务建立队列，并设置哪些阶段需要人工确认。电脑意外退出后，先核对中断任务的已有结果，再恢复执行。

更多队列和执行设置见[任务收件箱与调度](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md)。

<!-- chapter: butler -->
## 使用 Lumo 管家
<!-- keywords: 智能管家 lumo 已安排的工作 自动派发 专属助理 追进度 接着做 汇报 -->

管家可以回答问题、查任务状态，也能把需要实际执行的工作安排给项目里的 Agent 或角色，再汇总进度与交付。

### 把事情交给管家 <!-- delegate -->

1. 从侧栏打开「Lumo 管家」。在普通单人会话中，也可输入 `@lumo` 并选中管家，沿用当前项目。
2. 说明项目、目标和验收条件。例如「把商城改版项目里结算页的问题修好，并检查 390 像素宽时能否正常结算」。
3. 按当前设置确认派发。打开右上角的管家活动，进入相应任务或执行会话，处理审批、补充要求或验收。

[![Lumo 桌面端的管家欢迎页，显示快速开始示例和任务输入框](../apps/web/public/captures/butler-zh-CN-light.webp)](../apps/web/public/captures/butler-zh-CN-light.webp)

*可以从快速开始示例起草请求，再按自己的任务修改。*

开启团队协作并加入团队后，也可以在管家里[指派给具体成员或查询团队任务进度](https://lumo.org.cn/docs/guide/team-tasks#assistant)。

### 继续已有任务 <!-- continue -->

直接说出原任务名和新要求，例如「接着检查上次的结算页修复，再验证优惠码」。管家确认匹配项后会把补充送回原任务或会话。可在「设置 → Lumo 管家」调整管家的 Agent、账号、模型、权限和派发确认，以及允许自动选派的角色。

<!-- chapter: sharing -->
## 分享会话
<!-- keywords: 回话分享 对话分享 网页链接 公开 发布 外链 分享管理 删除 撤回 到期 快照 -->

把会话里选中的消息生成网页链接，适合把结论、步骤或讨论片段发给别人看。

### 选择、预览并发布 <!-- publish -->

> **从消息到分享链接**
>
> 1. **选择消息**\
>    勾选要发给对方的片段。
> 2. **核对原文**\
>    检查文字和链接，按需遮盖。
> 3. **设置期限**\
>    填写标题与到期时间。
> 4. **发布并复制**\
>    发布所选内容，复制网页链接。

1. 在会话右上角点「分享会话」，勾选想分享的消息，再点「预览分享」。
2. 编辑分享标题和到期时间。点「原文」检查文本、Markdown 和链接地址，再点「预览」确认排版。
3. 点「发布分享」后，复制生成的链接。拿到链接的人可在有效期内查看发布的内容。

[![分享预览页展示分享标题、到期时间、消息内容和发布按钮](../apps/web/public/captures/share-preview-zh-CN-light.webp)](../apps/web/public/captures/share-preview-zh-CN-light.webp)

*发布前可调整到期时间，并检查标题与选中的消息。*

> 分享发布的是所选消息当时的文本。如果包含内部联系方式、目录或其他敏感内容，可选中文字进行遮盖，或取消选择该条消息。

### 修改期限或撤回 <!-- manage -->

打开「设置 → 分享管理」，找到对应链接，可复制、修改到期时间或删除。删除后原分享链接失效。在已授权的远程设备上发布的分享，可在管理页切换到对应设备处理。

<!-- chapter: automation -->
## 定时任务与工作流
<!-- keywords: 计划 自动化 循环 定期 cron goal loop 定时执行 通知 飞书 企业微信 邮件 工作流 webhook MCP HTTP -->

把每周例行检查、每天的资料整理等重复工作交给计划任务。需要多步处理时，可以用工作流将步骤串起来。

### 设置定时执行 <!-- schedules -->

1. 打开「定时任务」，点「创建定时任务」，选择运行的项目、工作目录、Agent 或角色，填写要做的事。
2. 设置运行时间或频率，再确认执行权限。可以先手动运行一次，检查交付物和权限是否符合要求。
3. 在执行记录中查看每轮的状态、答复、文件与待审批项。按需配置结果通知渠道，详细设置见[通知指南](https://github.com/bubugx/lumo/blob/main/docs/notifications.md)。

计划依靠执行电脑运行，电脑需要保持在线并运行 Lumo。会话里的 `/goal` 适合持续推进一个目标，`/loop` 适合按间隔重复运行。

### 串联步骤与外部触发 <!-- workflows -->

需要把收集、整理和检查串起来时，可安装「工作流」插件，在工作流编辑器配置各个步骤、需要审批的环节和最后的结果。外部脚本或服务需要提交任务时，从「任务 → 接入与测试 → 外部 MCP / HTTP」设置调用方、允许的项目与操作。[外部接入步骤](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md#外部-mcp--http-如何接入)

<!-- chapter: roles -->
## 创建与设置角色
<!-- keywords: 角色设置 角色目录 新建角色 编辑角色 提示词 分工 人员 Agent 身份 -->

角色是一份可重复使用的工作分工。例如让「内容编辑」专门整理文稿，让「审核员」核对数字、出处和缺漏。每个角色可选自己的 Agent、模型和工具。

### 设置职责与能力 <!-- configure -->

1. 打开「设置 → Agent 与协作 → 团队角色」，或从会话输入区打开「角色目录」。
2. 从内置角色开始，或创建自定义角色。填写名称、职责和交付要求。例如「核对表格里的统计口径，列出无法确认的数字及所在行」。
3. 选执行 Agent、账号和模型。按岗位需要配置技能、资料及可用协作电脑，再保存。

[![角色编辑窗口显示职责说明、执行 Agent 和模型设置](assets/user-guide/roles.webp)](assets/user-guide/roles.webp)

*打开某个角色后，可一起设置身份职责和执行环境。*

### 在任务中用角色 <!-- assign -->

会话里可输入 `@` 并选择具体角色；也可切到 [角色协作模式](https://lumo.org.cn/docs/guide/collaboration)，让协调者按目标选人。已有角色的分类见[角色目录说明](https://github.com/bubugx/lumo/blob/main/docs/role-catalog.md)。

<!-- chapter: collaboration -->
## 角色模式与自动协作
<!-- keywords: 多 Agent 多角色 团队执行台 多人协作 并行 自动协作 交接 复核 角色模式 工作分配 -->

当一项工作需要多种职责时，用角色模式让协调者拆分任务、安排角色、整理交接并汇总结果。

需要邀请同事加入团队并分派任务时，使用[团队任务管理与分派（Beta）](https://lumo.org.cn/docs/guide/team-tasks)。

### 从目标发起协作 <!-- launch -->

1. 确保[角色目录](https://lumo.org.cn/docs/guide/roles)里有合适的角色，并为它们配好可用的 Agent。
2. 在会话输入区切到「角色模式」，或在对话模式中用 `@team` 发起协作。
3. 说明目标、可用资料和验收标准后发送。例如「根据会议纪要起草项目计划，再由另一位角色检查日期和负责人有没有遗漏」。

### 自动选派与点名指派 <!-- assign -->

默认由协调者从可自动调用的角色中安排分工。要指定执行人，在输入区输入 `@` 并选择对应角色，再说明要交给它的工作。有依赖或涉及同一批文件的操作会等待，互不影响的任务可并行。

> **角色如何协作**
>
> 1. **提出目标**\
>    说明资料、产物和验收标准。
> 2. **分派角色**\
>    协调者拆分工作和安排顺序。
> 3. **交接成果**\
>    在团队执行台查看共享文件。
> 4. **复核交付**\
>    根据验收标准检查最终产物。

### 查看任务进度 <!-- progress -->

在会话的「团队协作」进度条旁点「查看协作」打开团队执行台。在「角色流水」里查看参与角色、任务状态和等待原因。

### 查看交接和复核 <!-- handoff -->

在团队执行台切到「共享交接」，读交接说明、查看成果文件和复核记录。协调者可安排独立角色复核，发现问题时发出返工要求。需要调整时，在原会话补充要求。

[![团队执行台的共享交接视图包含参与角色、任务和交付](assets/user-guide/team-console.webp)](assets/user-guide/team-console.webp)

*通过「共享交接」查看角色提交的说明和对应产物。*

<!-- chapter: team-tasks -->
## 团队任务管理与分派（Beta）
<!-- keywords: 团队协作 团队管理 邀请码 成员 收件箱 任务看板 分派 子任务 待接收 交付 验收 返工 管家 -->

用团队任务把工作交给具体成员，跟踪接收和执行进度，并由指定验收人检查交付。这项桌面功能目前处于 Beta，默认关闭。个人任务可以直接在「任务」里管理。关闭团队协作会暂停同步，已有团队记录会保留。

### 开启团队协作并邀请成员 <!-- enable -->

1. 在桌面端打开「设置 → 通用 → 协作」，开启「团队协作」。
2. 在协作设置中点「创建团队」。创建成功后，侧栏会显示「团队管理」。所有者或管理员可以在「成员」页点「邀请成员」，把邀请码发给对方。
3. 对方也需开启团队协作，在协作设置中点「加入团队」并输入邀请码。加入和同步时，让创建团队的电脑保持在线并运行 Lumo。

![通用设置的协作区显示团队协作 Beta 开关，默认关闭](assets/user-guide/team-task-settings.webp)

*在「通用」设置中找到「协作」，点击右侧的开关。*

在桌面端「任务」的左侧展开「团队任务」，选择一个团队，右侧看板就会显示该团队的任务。可以直接在列表中切换团队，也可以点击看板顶部团队名称旁的关闭按钮清除筛选。

### 新建或分派已有任务 <!-- assign -->

**新建团队任务。** 从「团队管理 → 打开任务看板 → 新建团队任务」开始。也可以打开「任务 → 新建任务」，选择「团队任务」。填写名称、目标、范围和验收条件，再选择执行人。分组可留空。

![新建任务窗口选中团队任务，显示任务名称、说明、执行人、分组和创建并分派按钮](assets/user-guide/team-task-create.webp)

*选好执行人后，点「创建并分派」。*

**分派已有个人任务。** 在任务详情点「分派到团队」，展开「共享内容」核对任务名称和说明，再选执行人。如果任务正在执行，等本次执行结束后再分派给其他成员。

![分派任务窗口显示共享内容、执行人、分组和确认分派按钮](assets/user-guide/team-task-assign.webp)

*从「执行人」菜单选择团队成员，再点「确认分派」。*

分派给其他成员的任务会显示为「待接收」。分派人可在接收前重新分派。团队管理页支持按分组查看任务，并在树形视图中跟踪主任务与子任务。

### 接收任务、执行与验收 <!-- delivery -->

**接收任务。** 执行人在「任务 → 需要我处理」打开「待接收」卡片。核对分派人和任务要求后点「接收任务」，也可以选择「退回任务」并填写原因。

![收到的团队任务处于待接收状态，详情里有任务要求、接收任务和退回任务按钮](assets/user-guide/team-task-accept.webp)

**开始执行。** 接收后，团队任务进入「待执行」。如果在协作详情里，可点「前往执行」。要用 Agent 执行时，先在接收方电脑上核对项目、执行器、模型和权限，再启动任务。

![接收后的待执行任务详情显示执行项目、执行器、模型和底部的确认并执行按钮](assets/user-guide/team-task-execute.webp)

*在本机任务详情核对执行设置，再点右下角的执行按钮。*

**提交交付。** 执行人可以在详情里更新进展、讨论待澄清的问题，再填写交付说明并附上共享链接。提交前需要解决阻塞讨论，并完成子任务验收。

**验收交付。** 指定验收人在「交付与验收」核对当前版本，点击「验收交付」。可以直接「通过验收」，或填写修改意见后点「请调整」。每次提交都会保留对应的交付版本与验收意见。

![验收交付窗口显示本次交付版本、交付摘要、验收意见输入框和请调整与通过验收按钮](assets/user-guide/team-task-review.webp)

### 用管家派工与查询进度 <!-- assistant -->

在「Lumo 管家」中说明团队、成员、目标和验收条件，例如「把帮助中心改版的校对任务分派给文档组的小林，检查所有下载链接并交付问题清单」。也可以按任务名称查询接收和交付状态。分派成功时先等待对方接收，实际执行进度以任务记录为准。

### 查看共享范围 <!-- privacy -->

已启用的团队成员都可以查看任务状态、进展和历史，发表评论、回复或在团队群聊发起讨论。当前任务的分派、执行和验收由相应角色负责，阻塞交付的讨论由分派人、执行人或验收人设置和解决。任务要求与交付记录仅向指定参与人开放。来源电脑上的任务笔记和交付依据默认保留在本机，执行人可在「设备上下文权限」给指定参与人授权读取单条记录，并可撤回授权。

<!-- chapter: mobile -->
## 手机和平板连接
<!-- keywords: 移动端连接 手机连接 扫码 二维码 Android iPhone iPad APK 移动网页 配对 连不上 -->

手机或平板配对后，可以查看桌面会话、交办工作、处理审批或查看成果。工作继续由配对的电脑执行。

### 第一次扫码配对 <!-- pair -->

1. 让桌面 Lumo 保持运行。打开「设置 → 设备与协作 → 移动端连接」，点「生成手机二维码」。
2. Android 可安装预览客户端，iPhone 和 iPad 可打开[移动网页版](https://lumo.org.cn/mobile/)。在手机端打开「设备 → 扫码连接」，用手机扫桌面二维码。
3. 在桌面核对设备并点「允许连接」。需要在手机上查看会话、项目和任务时，再在桌面打开「允许远程协作」。

[![桌面移动端连接区域包含生成手机二维码按钮](assets/user-guide/device-pairing.webp)](assets/user-guide/device-pairing.webp)

*邀请有效期为 5 分钟，过期后可重新生成。二维码仅发给自己的可信设备。*

### 从手机继续跟进 <!-- follow-up -->

在底部打开「管家」或进入目标会话，可以补充消息、传附件、处理提问和授权。也可在「已安排的工作」打开实际任务。出现离线时，检查对应电脑是否开机、联网并运行 Lumo，恢复连接后可同步最新状态。连接不上时，先按[设备离线与扫码失败](https://lumo.org.cn/docs/guide/troubleshooting#device)检查。

[![手机会话中的数据分析师回复、销售统计结果和团队进度](../apps/web/public/captures/mobile-zh-CN-light.webp)](../apps/web/public/captures/mobile-zh-CN-light.webp)

*在原会话里查看统计结果，点输入框上方的「团队」查看各项任务的进度。*

<!-- chapter: remote-work -->
## 远程查看和操作任务
<!-- keywords: 允许 Lumo 远程连接 远程控制 远程会话 远程连接 远程审批 远程任务 离线 断开 远程使用 接续 -->

用手机或另一台电脑打开目标电脑上的 Lumo 工作，例如离开工位后查看进度、补充任务要求或确认一个审批。

### 打开远程工作台 <!-- enable -->

1. 完成[手机配对](https://lumo.org.cn/docs/guide/mobile#pair)或[电脑配对](https://lumo.org.cn/docs/guide/multi-computer#pair)。
2. 在执行电脑进入「设置 → 设备与协作」，开启「允许远程协作」。此权限默认关闭。
3. 在控制端选择目标电脑。进入它的会话、任务或项目区，查看执行状态，从原会话提交补充、回答提问或处理审批。

[![桌面工作台远程会话显示当前执行电脑与远程会话内容](assets/user-guide/remote-conversation.webp)](assets/user-guide/remote-conversation.webp)

*先核对当前执行电脑，再发送消息或审批操作。*

### 掉线与断开 <!-- disconnect -->

目标电脑需要在线并运行 Lumo。暂时断开时，从断开的一端点「重新连接」；需要收回授权时，选择「永久解除配对」。只在控制端移除设备会清除本机记录。远程桌面使用单独的控屏授权，详见[控制电脑桌面](https://lumo.org.cn/docs/guide/remote-desktop)。

<!-- chapter: multi-computer -->
## 设备连接与多电脑协作
<!-- keywords: 多电脑协作 两台电脑 批量派发 跨设备 电脑配对串 协作任务 汇总 工作电脑 家用电脑 -->

可以把适合不同运行环境的工作分开。例如让 Windows 电脑验证安装，让 Mac 整理发布说明，最后在一个地方汇总。

### 配对另一台电脑 <!-- pair -->

1. 在执行电脑的「电脑连接与协作 → 电脑配对」生成并复制配对串。
2. 在操作电脑打开同一页，点「添加电脑」并粘贴。在执行电脑核对请求并允许连接。
3. 需要访问该电脑的项目和任务时，在其设置中打开「允许远程协作」。可为每台电脑重新命名，便于区分。

### 派发和汇总 <!-- dispatch -->

> **多电脑派发流程**
>
> 1. **选择电脑**\
>    勾选在线且允许远程协作的设备。
> 2. **分配工作**\
>    为每台电脑指定项目和 Agent。
> 3. **跟进进度**\
>    在各自的会话中处理审批。
> 4. **汇总结果**\
>    结束后汇总成功任务的输出。

打开「协作任务」，为每台电脑指定项目、执行器和任务后派发。从协作记录查看状态；需要审批时打开对应设备的会话。各项工作结束后，可在一台成功设备上生成汇总。文件保留在各自电脑，查看详情时进入对应会话。

[![协作任务页中两台已连接的电脑，分别填入项目、执行器和任务要求](assets/user-guide/collaboration-dispatch.webp)](assets/user-guide/collaboration-dispatch.webp)

*设备选中后会显示单独的任务配置。确认每台电脑的要求后再点「开始协作」。*

若派发结果不明确，先点「核对派发结果」再决定是否重试。单台电脑失败时，其余电脑仍可继续。配对无法唤醒关机或休眠的电脑。

<!-- chapter: remote-desktop -->
## 控制电脑桌面
<!-- keywords: 远程控屏 远程桌面 屏幕共享 远程鼠标 远程键盘 常用按键 辅助功能 屏幕录制 Windows macOS -->

完成控屏授权后，可从手机或另一台电脑看目标电脑的屏幕，操作鼠标、键盘并切换显示器。

### 授权与打开画面 <!-- authorize -->

1. 先配对设备。在目标电脑的设备设置里为该控制端开启「允许控屏」。这项权限允许对方查看显示器和操作键鼠，只给可信设备开启。
2. 被控端支持 macOS 和 Windows，需要电脑在线、已解锁且正在运行 Lumo。Mac 还需在「系统设置 → 隐私与安全性」为 Lumo 打开「屏幕录制」（部分系统称「屏幕与系统音频录制」）和「辅助功能」，按提示重启客户端并检查桌面权限。
3. 在手机「设备」或电脑「已添加电脑」中，打开目标旁的「更多 → 控制电脑桌面」。

[![远程桌面查看器显示目标电脑画面，底部是暂停、显示器切换和文字输入控件](assets/user-guide/remote-desktop.webp)](assets/user-guide/remote-desktop.webp)

*控屏窗口上方显示目标设备，底部可切换显示器、发送文字或暂停画面。*

### 操作与退出 <!-- operate -->

- 点当前显示器名称（例如「主显示器」）切换屏幕。电脑上点击画面可直接打字，按 Esc 退出键盘控制，组合键可从「常用按键」发送。输入中文时可先在底部输入框组好文字再发送。
- 手机在画面中单指上下滑动可滚动。需要结束时，手机退出全屏或切到后台，电脑点「暂停画面」或返回设备。
- 重新连上后，等新画面收到再操作。锁屏后需在被控电脑本机解锁。Windows 安全桌面和部分高权限窗口会限制操作。

<!-- chapter: plugins -->
## 插件与工具扩展
<!-- keywords: 插件能力 插件市场 知识空间 Figma Design Git 需求空间 工作流 部署 浏览器 MCP Skills 规则 知识库 扩展 -->

插件给工作台增加可以直接使用的面板或工具。例如用「知识空间」整理资料、用 Design 编辑设计稿，或用「需求空间」跟踪需求和交付。

### 安装并使用插件 <!-- install -->

1. 在桌面打开「工具配置 → 插件」，选择要装的插件或按页面提供的方式添加安装包。
2. 查看插件要求的权限，确认后启用。界面类插件可从工作台打开；插件向 Agent 提供的工具会在需要时启动。
3. 以知识空间为例，打开插件，导入资料或创建笔记，再在会话里说明要基于哪些内容完成任务。需要调整权限、停用或移除时，回到插件管理。

[![知识空间插件展示笔记目录、Markdown 编辑区和预览](../apps/web/public/screenshots/knowledge-1440.webp)](../apps/web/public/screenshots/knowledge-1440.webp)

*知识空间可整理资料，也可以把相关内容带入工作会话。*

### 代码托管与变更审查 <!-- code -->

如果项目关联 Git 仓库，打开「代码托管」插件，选择要查看的仓库，检查文件差异、提交记录和分支。使用工作树可在独立目录里处理不同改动。需要提交、推送或发起合并请求时，先选中变更并核对目标分支，再确认操作。[代码托管说明](https://github.com/bubugx/lumo/blob/main/plugins/git-workspace/README.md)

### 技能、规则与外部工具 <!-- resources -->

- **Skills（技能）**提供可复用的工作步骤，例如按固定格式审核表格。
- **规则**记录项目约定，例如命名规范或交付要求。
- **MCP（外部工具连接）**让 Agent 调用已经配置并授权的外部服务。

在「工具配置」对应栏目添加，按需选择适用的项目范围。已有配置可在「从 Agent 导入」预览并复用。设计稿令牌请填到插件设置里。开发者可查看[插件接口文档](https://github.com/bubugx/lumo/blob/main/docs/plugin-api.md)。

<!-- chapter: agents -->
## 管理和切换 Agent
<!-- keywords: Agent 配置 安装管理 CLI 重新检测 更新 移除 Codex Claude Code Gemini OpenCode Cursor Kiro Qwen Kimi ZCode 账号切换 -->

不同 Agent 可处理不同类型的工作。可以保留熟悉的工具和账号，再为新会话或角色选一个合适的执行器。

### 检测、安装与更新 <!-- install -->

1. 进入「设置 → Agents → 本地 Agent」。已在电脑上安装过的工具，先点「重新检测」。
2. 缺少工具时点「安装管理」，选择 Agent 和适用于当前系统的方式，核对依赖和计划再执行。
3. 装完后按提示登录或选择自定义模型。以后从安装管理查看进度、更新或移除由 Lumo 管理的安装。

[![本地 Agent 列表显示安装状态和重新检测按钮](assets/user-guide/local-agents.webp)](assets/user-guide/local-agents.webp)

[![安装管理以 OpenCode 为例显示可用安装方式和检查安装计划按钮](assets/user-guide/install-manager.webp)](assets/user-guide/install-manager.webp)

*先检测本机工具，出现缺项时再打开安装管理。安装和登录各自有独立步骤。*

### 更换执行器和账号 <!-- switch -->

在会话输入区打开 Agent 或模型菜单，按需选择 Agent、账号和模型，再发送消息。任务排入队列或已经开始后，新的选择用于后续执行。普通会话可以带着已有对话交接，原工具的会话恢复能力由对应 Agent 支持情况决定。

Codex 和 Claude Code 支持独立账号实例，可在 Agent 的「账号」入口命名、登录和检查状态。用量按供应商返回的数据展示。找不到已装的 ZCode 桌面版时可先重新检测，再从安装管理查看独立 CLI 或官方源码方式。通过 Homebrew 或 WinGet 安装时，参见[安装与更新说明](https://github.com/bubugx/lumo/blob/main/docs/cli-package-manager-design-2026-11-09.md)。

<!-- chapter: models -->
## 配置自定义模型
<!-- keywords: 自定义模型 模型服务 配置 API Key Base URL 模型 ID 账号额度 供应商接口 OpenAI Claude Responses Messages -->

已有第三方模型服务、公司内部接口或自己的 API Key 时，可在 Lumo 保存一份模型配置，再由支持该服务的 Agent 使用。

### 添加和验证配置 <!-- add -->

1. 打开「设置 → 模型」，点「添加模型」，进入「添加模型配置」表单。
2. 按服务商指引填写名称、服务地址（Base URL）、模型名称或 ID、API Key。密钥填在独立字段，地址里无需附带密钥或账号信息。
3. 保存后打开会话，选支持它的 Agent，在模型菜单选刚添加的配置，发送一条短消息来确认连接。也可以在角色设置中给某个角色选择该配置。

[![添加模型配置窗口有配置名称、Base URL、模型 ID 和遮住的 API Key](assets/user-guide/model-config.webp)](assets/user-guide/model-config.webp)

*根据服务商给出的参数填写表单。图中为演示配置。*

### 处理连接失败 <!-- troubleshoot -->

- **找不到配置**。先检查当前 Agent 是否支持自定义接口，再核对模型配置所选协议。
- **身份验证失败**。检查密钥是否过期、接口地址是否对应，以及账号是否有这个模型的权限。
- **接口报错**。服务地址支持常见的服务根地址，以及以 `/chat/completions`、`/responses` 或 `/messages` 结尾的完整地址。服务商明确要求时，可在「高级设置 → 供应商接口」手动选协议。

<!-- chapter: a2a -->
## 连接远端 A2A Agent
<!-- keywords: A2A 支持 Agent Card 智能体互联 远程 Agent 外部助手 Agent 卡片 JSON RPC HTTP Bearer -->

A2A 用于把请求交给别人已部署的 AI 助手。例如你可以把资料核对交给团队的专用 Agent，随后在 Lumo 会话中查看返回结果。

### 添加远端连接 <!-- connect -->

1. 打开「设置 → Agents → A2A Agent → 添加 A2A Agent」。
2. 有 Agent Card（服务提供的连接说明）时，按界面读取配置。也可手动填写名称、服务地址和协议版本，根据服务要求选择 JSON-RPC 或 HTTP+JSON。
3. 服务需要身份验证时，填写令牌或指定的请求头。点「测试连接」，通过后保存。

[![添加 A2A Agent 对话框包含读取 Agent Card、服务地址、协议和认证设置](assets/user-guide/a2a-agent.webp)](assets/user-guide/a2a-agent.webp)

*可以先读取对方给的 Agent Card，再核对地址与认证要求。*

### 在会话里交办 <!-- send -->

在普通单人会话输入 `@`，选中已添加的 A2A Agent，描述要做的事。一次发送选择一个执行对象，模型由对方服务决定。原会话有运行或暂停的持续任务时，另开会话调用。遇到协议版本或认证错误，按服务方提供的版本和请求头核对设置。

<!-- chapter: recipes -->
## 场景教程
<!-- keywords: 实战 示例 场景教程 使用案例 工作流 交付 活动 周报 远程审批 -->

用手头的项目跟着做，完成一次可验收的交付、在手机上继续审批，或把一项重复工作安排成定时任务。

### 把活动安排交给管家 <!-- delegate -->

**完成目标**。得到一份有负责人和截止时间的活动清单，任务里能查到执行记录。

1. 在[项目](https://lumo.org.cn/docs/guide/workbench#projects)里关联活动资料目录，确认已经有可用的 Agent。
2. 打开[Lumo 管家](https://lumo.org.cn/docs/guide/butler#delegate)，输入「用活动项目的会议纪要生成一份安排表。每项列出负责人和截止时间，把纪要里没有确认的内容标为待定。保存为活动安排.xlsx」。
3. 在「已安排的工作」中打开任务。收到审批请求时，核对目录和操作，再决定是否批准。
4. 看到「待审核」后打开表格，检查负责人、日期和待定项是否与纪要一致。通过后标为完成，有缺漏就把具体行和修改要求填到返工说明。

### 离开电脑后继续处理任务 <!-- continue-on-phone -->

**开始前**。桌面保持联网并运行 Lumo，手机已[扫码配对](https://lumo.org.cn/docs/guide/mobile#pair)，执行电脑已开启「允许远程协作」。

> **从手机接手一次审批**
>
> 1. **打开原任务**\
>    从「已安排的工作」进入任务。
> 2. **检查请求**\
>    核对要执行的操作和影响范围。
> 3. **返回看结果**\
>    跟进同一会话里产生的文件。

如果需要看电脑上的完整应用界面，先为手机开启「允许控屏」，再打开[远程桌面](https://lumo.org.cn/docs/guide/remote-desktop#authorize)。

### 让 Lumo 按周产出报告 <!-- weekly-report -->

**完成目标**。每周在指定项目里留下一份报告，可以查看每轮实际执行结果。

1. 在[定时任务](https://lumo.org.cn/docs/guide/automation#schedules)中选项目、工作目录和 Agent，并设定每周的执行时间。时间按执行电脑的时区计算。
2. 用一段可重复的指令说明来源和文件名。例如「整理本周已确认的更新，按功能与待处理项分组，保存一份带日期的 Markdown 报告」。
3. 点「立即运行」先做一轮。看执行记录是否生成预期文件，确认运行时段电脑开着、联网且 Lumo 正在运行。

<!-- chapter: troubleshooting -->
## 常见问题与排查
<!-- keywords: 常见问题 FAQ 排错 不工作 扫码失败 无法连接 黑屏 等待 审批 失败 没反应 -->

从你看到的现象出发检查。先确认是 Agent 或模型连不上、任务在等待，还是设备已经离线。

### 找不到 Agent，或模型无法回复 <!-- agent -->

- **列表里找不到 Agent。** 在「设置 → Agents → 本地 Agent」重新检测，必要时打开「安装管理」。安装完成后检查是否登录了预期账号。
- **能选 Agent，但消息失败。** 先发一条短消息确认账号和模型。自定义模型请对照服务商给的地址、模型 ID 和密钥，确认 Agent 支持这个接口。[配置自定义模型](https://lumo.org.cn/docs/guide/models#troubleshoot)
- **A2A 连接报错。** 在设置里先点「测试连接」，再与服务提供方核对 Agent Card、协议版本和认证信息。[连接远端 A2A Agent](https://lumo.org.cn/docs/guide/a2a#connect)

### 任务停在等待或审核 <!-- task -->

- **等待确认。** 打开该任务的关联会话，看是否有提问或待批准的操作。
- **等待前置任务。** 查看任务详情里的依赖和队列状态，确认前一项工作是否交付。
- **已交付、待审核。** 对照验收条件检查文件，在任务详情确认通过或提出返工。如果电脑退出时任务被打断，先查看已发生的操作和已有文件，再决定是否恢复。[任务管理与验收](https://lumo.org.cn/docs/guide/tasks#accept)

### 设备离线、扫码失败或看不到画面 <!-- device -->

- **二维码已过期。** 在电脑上重新生成配对邀请，用手机再扫一次，并在电脑上批准。
- **设备已配对但会话打不开。** 核对当前选中的电脑，确认它醒着、联网、正在运行 Lumo，且开启「允许远程协作」。必要时在断开的设备上点「重新连接」。[远程操作任务](https://lumo.org.cn/docs/guide/remote-work)
- **远程会话可用但看不到桌面。** 对这台控制设备开启「允许控屏」，保持被控电脑已解锁。Mac 上检查「屏幕录制」及「辅助功能」的系统权限。[控屏授权步骤](https://lumo.org.cn/docs/guide/remote-desktop#authorize)
