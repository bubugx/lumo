# Lumo 插件开发指南

本文说明 Lumo 桌面端当前的插件 API v1。官网 `/docs/plugins` 和桌面端「工具配置 → 插件 → 开发文档」使用同一份指南，桌面端可离线阅读。

## 1. 插件能做什么

插件用于把自己的工作流程接入 Lumo。当前支持以下能力：

| 能力 | 展示位置或方式 | 示例 |
| --- | --- | --- |
| 左侧导航面板 | 声明 `contributes.sidebar` | 项目规范查看器、任务草稿、个人笔记 |
| 右侧工具页签 | 声明 `contributes.tool` | 检查清单、目标整理、辅助信息面板 |
| 纯逻辑后台实例 | 声明 `entry`，省略界面入口和 `plugin.command` | 工作台首屏后启动，响应知识库变化 |
| Agent 工具后台实例 | 在 `contributes.tools` 声明 `plugin.command` | 收到工具调用时启动，使用来源会话的授权 |
| 读取项目文件 | `workspace.read` | 读取当前关联项目的 `AGENTS.md` 或说明文档 |
| 填写任务草稿 | `composer.write` | 追加需求、设计标注和截图附件，交给用户确认发送 |
| 发送桌面系统通知 | `notifications.send` | 提示同步完成或导出失败 |
| 向 Lumo 管家推送消息 | `concierge.push` | 静默汇报动态卡片，或在用户开启开关后唤醒管家自动处理外部事件 |
| 同步设计稿 | `figma.*` | 在右侧读取 Figma 页面、完整节点和 PNG / SVG |
| 保存插件数据 | `storage.get` / `storage.set` | 保存目标、偏好设置或上次编辑的草稿 |
| 知识库管理与检索 | `knowledge.*` | 导入文档、目录、站点，使用本地全文 + Embedding 检索 |
| 执行插件逻辑 | 隔离 WebView 中的 JavaScript 入口 | 文本转换、生成检查清单、处理本地面板数据 |

不要求选定项目的功能也可以使用，例如笔记、存储和填写草稿。读取项目文件时才需要关联项目。

插件可以通过统一工具网关按需管理规则、Skill、MCP 配置、知识库、角色、工作流、任务、定时任务和会话，也可以调用其他插件注册的工具。需要实时执行上下文的浏览器、终端、电脑操作等工具仍需有效的来源 Agent 执行；后台工具继承来源会话与执行授权。网关不提供任意凭据读取或任意原生 IPC 转发，具体能力以发现和加载结果为准。

## 2. 五分钟创建一个插件

新建一个目录，包含以下三个文件。不需要 npm，也不需要单独启动服务：

```text
my-focus-plugin/
├── lumo.plugin.json
├── panel.html
└── index.js
```

`lumo.plugin.json`：

```json
{
  "apiVersion": 1,
  "id": "example.focus",
  "name": "我的专注面板",
  "version": "1.0.0",
  "description": "将目标整理成可执行的任务草稿。",
  "permissions": ["composer.write", "storage"],
  "panel": "panel.html",
  "entry": "index.js",
  "contributes": {
    "sidebar": { "id": "focus", "label": "专注面板" },
    "tool": { "id": "focus-tool", "label": "专注" }
  }
}
```

`panel.html` 只写面板内容，宿主会提供 HTML 外壳和运行环境：

```html
<h2>这次想完成什么？</h2>
<textarea id="goal" aria-label="任务目标" placeholder="输入一个具体目标"></textarea>
<button id="draft" type="button">添加到输入框</button>
<p id="status" role="status"></p>
```

`index.js`：

```js
const goal = document.getElementById('goal');
const status = document.getElementById('status');
const button = document.getElementById('draft');

lumo.invoke('storage.get', { key: 'draft' })
  .then(value => { if (typeof value === 'string') goal.value = value; })
  .catch(error => { status.textContent = error.message; });

button.addEventListener('click', async () => {
  if (!goal.value.trim()) {
    status.textContent = '请先填写目标';
    return;
  }
  button.disabled = true;
  try {
    await lumo.invoke('storage.set', { key: 'draft', value: goal.value });
    await lumo.invoke('composer.write', {
      mode: 'append',
      text: `请完成以下目标：\n${goal.value}\n\n先说明方案，再实施并验证。`
    });
    status.textContent = '草稿已填入聊天输入框，请确认后发送。';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
```

1. 打开「工具配置 → 插件 → 导入插件」，选择直接包含这三个文件的目录。在「已安装」中找到「我的专注面板」，核对「填写对话草稿」和「保存插件数据」两项权限，再启用插件。
2. 先打开一个未归档的本地会话，在聊天输入框里写下「原有草稿」，暂时不要发送。点击左侧「专注面板」或右侧工具页签「专注」打开插件。
3. 输入「整理本周计划」，点击「添加到输入框」。回到会话后，确认「原有草稿」仍在，下面追加了包含「整理本周计划」的任务草稿。插件不会自动发送消息。

如果看到「请先打开要添加内容的会话」，请先回到聊天页打开目标会话，再从插件面板重试。

本节中的三个文件可作为最小入门示例。仓库还提供完整的 `plugins/knowledge-studio`，演示知识库导航、资料导入、混合检索、引用、笔记编辑与对话衔接。

## 3. 清单字段与校验

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `apiVersion` | 数字 | 必须为 `1` |
| `id` | 字符串 | 稳定唯一 ID，只使用英文字母、数字、连字符 `-`、点 `.`；例如 `example.focus` |
| `name` | 字符串 | 插件列表使用的名称，建议始终填写 |
| `version` | 字符串 | 插件版本，建议采用 `1.0.0` 这样的语义版本 |
| `description` | 字符串 | 向用户说明用途 |
| `permissions` | 字符串数组 | 只声明实际使用的权限；没有宿主调用时填写 `[]` |
| `backgroundProcess` | 对象，可选 | 平台到包内可执行文件路径的映射，需要声明 `process.background` |
| `panel` | 字符串，可选 | 相对目录的 HTML 内容文件，提供可见界面时填写 |
| `entry` | 字符串，可选 | 相对目录的 JavaScript 文件；纯逻辑插件必须填写 |
| `icon` | 字符串，可选 | 包内 SVG、PNG、JPEG、WebP 相对路径，最大 128 KiB；用于左侧、右侧和插件列表 |
| `minimumClientVersion` | 语义版本字符串，可选 | 插件依赖特定版本引入的宿主能力时，填写最低客户端版本 |
| `contributes` | 对象，可选 | 声明 `sidebar`、`tool`、Agent 工具 `tools`、输入框引用 `composerReferences` 或精确定位支持 `resourceNavigation` |

文件路径必须位于插件目录内。本地导入时，清单、面板和入口各限 2 MiB。市场 npm 包的 `lumo.plugin.json` 和 `package.json` 各限 64 KiB。导入时应用保存面板与入口快照，源码修改后需重新导入。

`id` 也是插件存储命名空间。更新同一插件应保留 ID；不同插件应使用不同 ID。没有自动版本迁移与版本回退，升级前应保留源码副本。

## 4. 扩展左侧面板和右侧工具

```json
{
  "contributes": {
    "sidebar": {
      "id": "project-notes",
      "label": "项目笔记",
      "description": "在主内容区查看项目笔记"
    },
    "tool": {
      "id": "notes-tool",
      "label": "笔记",
      "description": "在会话右侧显示笔记"
    }
  }
}
```

这两个声明都要求提供 `panel`。入口的 `id` 只能包含英文字母、数字、`-`、`_`、`.`，长度不超过 80；`label` 为非空文本，UTF-8 长度不超过 80 字节。

`sidebar` 在左侧主导航添加入口，打开后显示完整内容面板；`tool` 在会话右侧工具栏添加页签。两者可单独使用，也可以同时声明。停用插件会移除对应入口并停止实例。

清单至少提供 `panel` 或 `entry`。左右界面入口都需要 `panel`。省略 `contributes.sidebar` 和 `contributes.tool` 即可省去可见入口，插件列表也会省去「打开」按钮。无界面的插件将逻辑放在 `entry`。纯逻辑插件启用后由工作台启动，声明 `plugin.command` 时则由工具队列按需启动。停用会销毁实例。

顶部不再提供统一插件浮窗入口，独立页面也不会在应用标题栏重复显示插件名。插件可以在自己的内容区域提供页面标题。设置中的「打开」优先进入左侧页面；只有右侧贡献时打开会话右侧工具。

```json
{"apiVersion":1,"id":"example.logic","name":"知识同步助手","version":"1.0.0","description":"知识库变更时更新插件缓存。","permissions":["knowledge.read","storage"],"entry":"index.js","icon":"assets/logo.svg"}
```

`icon` 使用插件包内文件，不支持网络地址、绝对路径、`..` 或 data URL。宿主读取快照后以图片方式显示，不向宿主 DOM 注入 SVG；图标缺失或不可显示时回退为拼图图标。建议使用 24×24 的透明 SVG，兼顾亮暗主题。图标文件也必须加入 npm `files` 白名单。

知识空间示例声明 `icon: "icon.svg"`，左右入口与插件卡片会自动使用书本星光图标。

## 5. 调用宿主 API

所有调用都使用同一个 Promise 接口：

```js
const result = await window.lumo.invoke(method, args);
```

`args` 省略时默认为 `{}`。`entry` 执行时已可调用宿主 API，面板插件也可访问已加载的 DOM。调用失败时 Promise 以 `Error` 拒绝。面板可以显示错误，纯逻辑插件可以在 WebView 控制台记录错误。

| 方法 | 参数 | 返回值 | 权限 |
| --- | --- | --- | --- |
| `workspace.read` | `{ path: string }` | UTF-8 文本字符串 | `workspace.read` |
| `composer.write` | `{ text: string, mode?: "append" 或 "replace", files?: {name, data}[] }` | `{ ok: true }` | `composer.write` |
| `tasks.propose` | `{ idempotencyKey, draft, stage?, evidence?, projectRequired?, requiredParameters?, clarificationRequired?, clarificationNote? }` | 已登记的收件箱任务，含 `id`、`state` 和 `stage` | `tasks.propose` |
| `notifications.send` | `{ title: string, text: string }` | 桌面宿主接受发送请求后返回 `null` | `notifications.send` |
| `concierge.push` | `{ idempotencyKey, mode: "notify" \| "wake", text, title?, sourceRef?, workspaceIds?, desktopNotify? }` | `{ sessionId, messageId, mode, runId?, deduplicated, status }` | `concierge.push` |
| `storage.get` | `{ key: string }` | JSON 值；不存在时为 `null` | `storage` |
| `storage.set` | `{ key: string, value: JSON值 }` | `{ ok: true }` | `storage` |
| `knowledge.list` | `{}` | 共享知识库资源数组（全局与当前项目） | `knowledge.read` |
| `knowledge.search` | `{paths: string[], query: string}` | `{results, mode, notice}` | `knowledge.read` |
| `knowledge.pickSources` | `{directory?: boolean}` | 用户选择的文件或目录路径数组 | `knowledge.write` |
| `knowledge.save` | `{name, sources, path?}` | 新增或更新后的知识库资源 | `knowledge.write` |
| `context.read` | `{}` | `{ sessionId, sessionName, surface }` | `session.read` |

可以订阅共享知识库变化，返回值是取消订阅函数：

```js
const unsubscribe = lumo.on('knowledge.changed', async () => {
  const collections = await lumo.invoke('knowledge.list');
  // 更新列表，不要覆盖用户当前正在编辑的草稿。
});
```

事件表示资源清单已改变。纯逻辑插件也可订阅，读取文档仍需要 `knowledge.read` 权限。应用内新增、编辑、移除或重新扫描知识资源后都会通知。磁盘外部改动需要先在宿主刷新资源。用户切换项目后，下一次 `workspace.read` 使用新的当前项目。

使用 `session.read` 权限可通过 `context.read` 读取当前会话标识、名称和入口类型。交互面板可进一步通过 `collaboration.snapshot` 获取当前协作会话的公开运行信息，字段和范围见「协作可视化插件接口」。

### 运行插件自己的后台程序

在清单的 `permissions` 中加入 `process.background`，再声明程序在包内的路径。支持 `macos-aarch64`、`macos-x86_64`、`linux-aarch64` 和 `linux-x86_64`。包里只需包含所支持的平台。每个入口须为独立可执行文件，随包声明的程序总计最多 32 MiB，发布仍适用插件安装包大小限制。

```json
{
  "permissions": ["process.background"],
  "backgroundProcess": {
    "macos-aarch64": "bin/worker-macos-arm64",
    "macos-x86_64": "bin/worker-macos-x64"
  }
}
```

将这些字段加到已有的插件清单中，保留 `entry` 或 `panel`。安装后在「工具配置 → 插件 → 权限」启用插件并勾选「允许后台进程」。该选项默认关闭。程序以当前系统用户身份在 Lumo 沙箱外运行，macOS 的辅助功能等系统授权仍由系统管理。

交互面板和无界面纯逻辑插件可使用 SDK 的 `backgroundProcess.start()`、`status()`、`stop()` 和 `write(text)`，或直接调用：

```js
await lumo.invoke("process.start");
await lumo.invoke("process.write", { text: JSON.stringify({ type: "ping" }) + "\n" });
const status = await lumo.invoke("process.status");
const output = new TextDecoder().decode(Uint8Array.from(atob(status.outputBase64), (c) => c.charCodeAt(0)));
console.log(status.state, output);
```

`start`、`status` 和 `stop` 返回 `state`、`pid`、`exitCode`、`outputBase64` 和 `outputOffset`。重复启动会复用当前进程。`write` 向标准输入排队，每次最多 16 KiB。程序的标准输出和标准错误合并为同一字节流，`status` 返回最近 64 KiB 及该段输出在字节流中的起始偏移。程序通过 `LUMO_PLUGIN_DATA_DIR` 获得自己的持久数据目录。

程序应以前台方式运行，并让子进程留在同一个进程组。关闭插件面板或隐藏 Lumo 主窗口时进程可以继续运行。关闭授权、停用或移除插件、切换已启用的插件版本及正常退出 Lumo 时，宿主会终止进程组。进程自行退出后可以再次调用 `start`。Agent 工具调用实例与浏览器客户端不可使用此接口。

#### 从后台程序调用 Lumo

Lumo 通过环境变量 `LUMO_PLUGIN_RPC_FD` 把一个已连接的双向文件描述符交给后台程序。程序对该描述符读写 UTF-8 JSON，每条消息以换行结束。原来的标准输入、输出和日志照常使用。

```json
{"id":1,"method":"storage.get","args":{"key":"cursor"}}
```

宿主用同一个 `id` 返回 `result` 或 `error`。单条请求最多 64 KiB，回执最多 1 MiB。身份与会话由宿主绑定，程序只发送 `id`、`method` 和 `args`。同一个后台进程最多执行一个 `agent.run`；执行期间仍可提交徽标等请求，回执可能按不同顺序到达，请用 `id` 匹配。

| 方法 | 清单权限 |
| --- | --- |
| `storage.get/set/list/delete/batch/stats` | `storage`，数据与插件界面共用 |
| `notifications.send` | `notifications.send`，参数仍是 `title` 和 `text` |
| `concierge.push` | `concierge.push`，仍遵循管家配置与派发授权 |
| `tools.search/load/read/call/graph` | `tools.read` 或 `tools.call`，按现有网关规则调用，`tools.call` 需要写入权限 |
| `agent.list/run` | `agent.run`，发现并使用客户端已配置的 Codex、Claude Code 和模型 |
| `sidebar.setBadge` | `sidebar.badge`，更新调用插件在左侧导航的徽标 |

工具参数与插件 SDK 一致。先搜索并加载所需工具，再通过 `tools.read` 或 `tools.call` 执行，调用时提供稳定的 `commandId`。检查返回的工具回执中是否有 `isError`。

进程使用首次启动时由宿主选定的会话，之后切换前台会话不会改变绑定。无会话启动时，程序仍可读写插件私有数据、发送已授权通知、向管家推送，以及调用 `project_list` 等全局工具。需要项目引用、会话或正在执行的 Agent 的工具继续沿用各自的授权检查。关闭后台进程授权或停用插件时通道关闭。

#### 指定 Agent 和模型进行后台执行

后台程序可先调用 `agent.list` 获取客户端保存的 Agent、账号实例和自定义模型配置 ID，再调用 `agent.run` 发起一次执行。每次运行独立返回 `runId`、`agentId`、`model` 和 `text`，不会创建或切换聊天会话。

```json
{"id":2,"method":"agent.run","args":{"agentId":"codex","profileId":"hy4-profile-id","prompt":"根据以下诊断信息给出排查结论。"}}
```

`profileId` 选择客户端已保存的自定义模型配置，例如配置为 Hy4-flash 的条目；使用 Agent 自己的模型目录时传 `nativeModel`。每次最多指定其中一项。也可传 `providerInstanceId` 选择该 Agent 的已配置账号。运行使用现有 Agent 和模型配置，调用方无需提供模型凭据。

默认在临时目录执行。需要让 Codex 查看已登记项目时，传入 `workspaceId` 并声明 `workspace.read`。Codex 的文件工具只能读取本次批准的目录和运行所需的系统文件。宿主在发送任务前核对 Codex 返回的权限配置，旧版 Codex 若无法确认则需要更新。Claude Code 使用传入内容生成文本。后台调用沿用宿主的单次执行超时，所属进程停止时取消仍在运行的请求。

### 更新左侧入口徽标

在清单中声明 `contributes.sidebar` 和 `sidebar.badge` 权限。插件脚本调用 SDK 的 `sidebar.setBadge(count)`，或调用 `lumo.invoke("sidebar.setBadge", { count })`。独立后台程序也可向 `LUMO_PLUGIN_RPC_FD` 发送同名请求。

```json
{"id":3,"method":"sidebar.setBadge","args":{"count":3}}
```

`0` 清除徽标，`1` 显示红点，其他正整数显示数量，超过 99 显示 `99+`。徽标仅作用于调用插件的左侧入口。关闭插件面板后仍可更新，停用或移除插件时清除。

### 提交任务收件箱提案

在插件清单的 `permissions` 中加入 `tasks.propose`，由用户启用插件。`draft` 需要 `title` 和 `instruction`，可补充执行器 `agentId`、项目 `workspaceId` 和业务参数 `parameters`。宿主登记插件来源。由 `plugin.command` 启动的实例需要在有写入授权的工具调用期间提交。

在提案顶层传入 `stage` 来指定初始看板阶段。回执包含任务 `id`、底层状态 `state` 和当前看板阶段 `stage`。请用 `stage` 显示所属看板列。

| 看板阶段 | 初次提交时的条件 |
| --- | --- |
| 待澄清 `clarify` | 明确要求用户澄清。可用 `clarificationNote` 说明待确认事项。 |
| 待执行 `ready` | 已填写执行器，`projectRequired` 为 `true` 时已填写 `workspaceId`，`requiredParameters` 列出的参数均已填写，且 `clarificationRequired` 为 `false` 或省略。任务等待用户确认启动。 |
| 执行中 `running` | 登记正在外部执行的事项。`evidence` 必须填写进度说明或依据。可在桌面和手机端提交审核。 |
| 待审核 `review` | 登记已有交付。`evidence` 必须填写结果说明或依据。用户可在看板验收。 |
| 已完成 `done` | 登记已完成事项。`evidence` 必须填写结果说明或依据。 |

省略 `stage` 时，宿主保存 `state: "pending"`。指定 `clarificationRequired: true` 或缺少执行信息时进入待澄清，其余提案进入待执行。`running`、`review` 和 `done` 保存登记依据。插件登记独立于 Lumo 的执行会话。用户可在收件箱确认启动待执行任务。

桌面端和手机端都可以为外部执行中的任务登记交付结果并提交审核。直接登记为已完成会显示登记记录。用户在收件箱通过审核时，宿主另行保存验收记录。

```js
const task = await lumo.invoke('tasks.propose', {
  idempotencyKey: 'sync-report-123',
  draft: {
    title: '验收同步报告',
    instruction: '核对失败记录的原因分类和处理结论。',
  },
  stage: 'review',
  evidence: '同步检查已完成。报告共包含 24 条记录，其中 3 条超时已复核。',
});
console.log(task.id, task.stage); // 首次提交为 review
```

为每项提案使用独立的 `idempotencyKey`。相同内容重试时沿用原键，宿主返回原任务的当前状态。使用同一键提交不同内容会报错。

### 发送桌面系统通知

在插件清单的 `permissions` 中加入 `notifications.send`。下面的无界面插件会在隐藏实例启动时提交一条本机系统通知。将两个文件放在同一目录，通过「工具配置 → 插件 → 导入插件」导入，检查权限后启用。

将清单保存为 `lumo.plugin.json`。

```json
{
  "apiVersion": 1,
  "id": "example.notify",
  "name": "通知示例",
  "version": "1.0.0",
  "description": "后台实例启动时发送一条本机系统通知。",
  "permissions": ["notifications.send"],
  "entry": "index.js"
}
```

将入口保存为 `index.js`。

```js
window.lumo.invoke('notifications.send', {
  title: '后台实例已启动',
  text: '这条通知来自 Lumo 的纯逻辑插件。'
}).catch(error => console.error(error.message));
```

交互面板可以在操作完成后调用同一接口。由 `plugin.command` 启动的后台工具实例需要在有写入授权的工具调用期间发送。使用 SDK 时可从 `@lumo/plugin-sdk` 导入 `notifications`，在打包的入口中调用 `notifications.send({ title, text })`。

两个字段都必填，标题去掉首尾空白后必须有内容。宿主用「插件名 · 标题」作为通知标题，组合后最多 1,024 个 UTF-8 字节。正文输入最多 64 KiB。超出输入上限时调用失败。系统通知正文最多 500 个 UTF-8 字节，超过时沿字符边界截断并加上省略号。

接口的投递目标为桌面客户端所在设备的系统通知中心。桌面宿主接受发送请求后返回 `null`，横幅展示由操作系统设置决定。浏览器预览会返回桌面专用错误。客户端版本需要支持 `notifications.send` 权限，可在「设置 → 应用更新」查看更新。

### 向 Lumo 管家推送消息或唤醒处理

在插件清单的 `permissions` 中加入 `concierge.push`，由用户启用插件。支持两种投递模式：

- `mode: "notify"`（默认推荐）：向 Lumo 管家会话（`kind: "lumo"`）追加一条带插件来源标识的动态卡片，**不触发模型执行（零 Token）**。适合同步状态、构建完成汇报与监控摘要。
- `mode: "wake"`：向 Lumo 管家会话入队一条保留插件来源的事件消息并唤醒管家处理（可由管家按当前权限自动派发子任务并回收结果）。**需要用户在「设置 → Lumo 管家」中显式开启「允许插件唤醒 Lumo 管家自动处理事件」**，未开启时宿主拒绝新的唤醒。关闭开关、停用插件或撤回权限后，宿主会在启动前移除待执行的唤醒。

```js
const receipt = await window.lumo.invoke('concierge.push', {
  idempotencyKey: 'wecom-msg-20261222-001',
  mode: 'notify',
  title: '企微新需求提醒',
  text: '收到来自产品群的新需求：**优化导出 CSV 性能**。',
  sourceRef: {
    label: '查看原始会话',
    url: 'https://example.com/threads/001',
  },
  desktopNotify: true,
});
console.log(receipt.sessionId, receipt.messageId, receipt.deduplicated);
```

使用 SDK 时可从 `@lumo/plugin-sdk` 导入 `concierge`，调用 `concierge.push(request)`。

约束与安全边界：

- `idempotencyKey` 必填且在插件内唯一，重试必须复用原键；相同请求（含桌面通知选项）返回历史受理回执（`deduplicated: true`），不同内容复用同一键会报错。
- `title` 最多 160 个字符，`text` 最多 32 KiB；`sourceRef.url` 若填写必须为 `http://` 或 `https://` 链接。
- 宿主按插件与模式做 60 秒滑窗限流：`notify` 每分钟最多 10 次，`wake` 每分钟最多 3 次。
- 唤醒回执的 `queued` 表示接受入队。模型收到带插件身份的外部事件数据，后续操作遵循管家现有权限与派发审批。外部事件不会被 Lumo 记忆系统当作用户长期偏好收录。
- 由 `plugin.command` 启动的后台工具实例需要在有写入授权的工具调用期间调用。

## 6. 读取当前项目文件

清单声明 `workspace.read` 后：

```js
try {
  const text = await lumo.invoke('workspace.read', { path: 'AGENTS.md' });
  document.getElementById('result').textContent = text;
} catch (error) {
  document.getElementById('result').textContent = error.message;
}
```

路径相对于当前关联项目。该项目必须已经注册，插件必须仍启用。后端规范化路径，拒绝项目目录以外的路径和符号链接逃逸。读取文本的大小上限为 2 MiB；不提供二进制文件读取。

未关联项目时会返回「没有工作区」。文件不存在、读取失败或路径超出范围时也会报错。建议让用户选好项目后重试，并用 `textContent` 展示文件内容，避免将文档当作 HTML 执行。

## 7. 填写聊天输入框

```js
await lumo.invoke('composer.write', {
  text: '请检查当前项目的测试失败，先说明原因，再提出修改方案。'
});
```

该方法把文本和可选附件交给当前聊天输入框作为草稿，不自动发送任务。单次最多 50,000 个 JavaScript 字符，超出部分会截断。默认替换文本，传入 `mode: 'append'` 则追加到已有草稿。用户仍可编辑、选择 Agent 和权限后再发送。

从 Lumo 0.1.14 起支持 `files`：每个文件提供 `name` 和不含 data URL 前缀的 Base64 `data`，一次最多 8 个文件，总大小最多 18 MiB。宿主将其复制为实际本地会话附件。写入期间若会话已切换或插件被停用，则拒绝投递。不要把令牌放在附件中。

```js
await lumo.invoke('composer.write', {
  text: '请根据设计标注实现界面。',
  mode: 'append',
  files: [{ name: '设计标注.json', data: encodedJson }]
});
```

请在用户点击明确按钮后调用，避免页面初始化时覆盖草稿。此接口不返回当前草稿或历史会话内容。

## 8. 保存插件数据

```js
await lumo.invoke('storage.set', {
  key: 'preferences',
  value: { language: 'zh-CN', compact: true }
});
const preferences = await lumo.invoke('storage.get', { key: 'preferences' });
```

数据按插件 ID 和集合隔离，保存在客户端统一数据库 `~/.lumo/host-runtime/host.sqlite` 的 `plugin_records` 表。键最长 500 字节，每个 JSON 值最多 1 MiB，每插件通用记录总量最多 8 MiB，写入在事务中校验配额。旧 JSON 文件和 WebView 历史值自动迁移；旧文件保留备份用途，后续读写使用数据库。传入可以 JSON 序列化的值；不要传入 `undefined`、函数或循环引用。

支持通过 `storage.list/delete/batch/stats` 列举、删除、事务批量处理及查询用量，并可使用命名集合；详见下方统一存储章节。保存 `null` 表示空值，删除键使用 delete。当前没有通用存储变更广播接口。重启应用后数据仍保留；不同安装实例拥有独立数据。移除插件不会主动清理其历史存储。

不要将 API Key、登录凭据或大文档当作插件偏好保存。多个展示位置可能创建独立的 iframe 实例，它们共享同 ID 的存储，但内存和 DOM 独立，存储更新不会自动同步到另一个已打开面板。可以在面板里提供「重新载入」按钮。

## 9. 布局、主题与无障碍

宿主会将以下 CSS 变量同步到插件，亮色、暗色和自定义主题都适用：

| 变量 | 用途 |
| --- | --- |
| `--surface` | 面板背景 |
| `--soft` | 次级背景 |
| `--text` | 正文 |
| `--muted` | 辅助文字 |
| `--border` | 边框 |
| `--accent` | 主题强调色 |
| `--on-accent` | 强调色上的文字 |

```html
<style>
  .hint { color: var(--muted); line-height: 1.7; }
  .card { border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
</style>
```

宿主为 body、button、textarea 提供基础样式，但没有注入 React 或 UI 组件库。请适配窄工具栏宽度，给可交互控件设置可读名称，保留键盘操作与焦点反馈。不要把关键文字颜色固定为黑色或白色。

主题消息会在面板加载后同步，样式应始终引用变量。插件无需解析宿主的内部消息或随机 token。

Lumo 0.1.14 起可以监听面板可见性，隐藏时停止轮询、显示时按需恢复。纯逻辑插件的隐藏实例会收到 `visible: false`：

```js
lumo.on('surface.changed', ({ visible }) => {
  // 只在可见时同步，避免后台请求消耗配额。
});
```

## 10. 使用 React、TypeScript 或其他框架

可以使用喜欢的前端工具开发，然后把构建产物整理为上述清单结构：

1. 将组件挂载到 `panel.html` 的根节点。
2. 把浏览器 JavaScript 打成一个普通脚本文件，填入 `entry`。可采用 IIFE 格式。
3. CSS 内联到 `panel.html`，小图片使用 data URL 或内联 SVG。
4. 将框架依赖一起打包，不依赖运行时从 CDN 加载。

TypeScript 中可加入以下声明：

```ts
export {};
declare global {
  interface Window {
    lumo: {
      invoke<T = unknown>(method: string, args?: Record<string, unknown>): Promise<T>;
    };
  }
}
```

宿主将入口内容内联为普通脚本运行，不提供 ESM 模块解析和 npm 依赖解析。相对的 JS、CSS、图片或 `fetch('./file')` 不会从插件源码目录自动加载。不要原样导入依赖外部 chunks 的 Vite dist；请生成单文件脚本并将资源内联。

## 11. 生命周期与隔离边界

导入后默认停用。桌面版为每个已打开的插件实例创建独立原生 WebView、独立存储上下文和独立回环通信端点。主工作台不再执行插件脚本。macOS 的实体 WebContent 进程分离、死循环、崩溃和请求洪泛隔离由 `scripts/verify-plugin-isolation-native.mjs` 验证；Windows / Linux 使用各自的独立数据上下文，仍需在对应平台实测。浏览器预览使用独立 MessagePort，浏览器决定进程分配，不能作为桌面进程隔离的替代验收。

插件文档仍放在原生 WebView 内的 `sandbox="allow-scripts allow-forms allow-downloads"` iframe 中，保持不透明来源。首次握手只传递专用 MessagePort；可信容器把消息送到当前实例的本地 WebSocket，原生层检查来源、随机端点、消息大小、频率及并发，再经该实例的事件通道交给权限分发器。插件不能直接调用 Tauri，也不能读取主工作台 DOM、模型凭据或其他插件存储。宿主 API 仍负责最新权限及文件路径检查。

每实例最多 16 个待处理请求、64 条入站消息/秒、16 MiB 入站流量/秒，单消息最多 9 MiB。心跳每秒一次，连续 12 秒无心跳或通信断开时停止当前实例；未建立连接的实例 15 秒超时。故障提供重新加载入口，不自动重放已接纳的写入或工具任务。对于进程之外的系统内存、CPU 总负载、系统 WebView 服务和特权宿主 API，不承诺完全无资源竞争。

| 实例 | 启动时机 | 生命周期 |
| --- | --- | --- |
| 左侧页面、右侧工具 | 用户打开对应界面 | 由面板容器管理。左侧保留最多 6 个最近打开的页面，返回时复用实例 |
| 纯逻辑后台 | 工作台首屏后加载已启用且无界面入口、无 `plugin.command` 的插件 | 在隐藏 WebView 中运行，停用或移除后结束 |
| Agent 工具后台 | 已启用的插件收到 `plugin.command` 调用 | 在独立的隐藏 WebView 中执行，启动后保留实例供后续调用 |

关闭桌面主窗口会隐藏窗口，后台实例可继续运行。退出 Lumo 时实例结束，进行中的工具调用在重启后保留原回执状态，由调用方核对结果。定时任务由 Lumo 桌面宿主调度。

面板不可见时宿主隐藏原生视图，并发送 `surface.changed`，插件可暂停绘制。缓存淘汰、停用、移除或容器卸载时，宿主关闭对应视图与通道。独立实例共享同一插件 ID 的存储，草稿等需要跨实例保留的数据可写入 `storage`。

本地生成的 blob/data 文件允许导出到系统下载目录，以唯一文件名前缀防止覆盖；外部导航、弹窗和直接网络下载不会由插件容器接管。表单请 `preventDefault()` 并通过 SDK 调用宿主；CSP 的 `form-action 'none'` 继续限制向外提交。

应用的 CSP 会限制外部脚本和网络访问，当前没有可声明的任意联网权限。不要依赖远程 CDN 或任意第三方 API。插件市场提供经审核的 npm 包索引，安装时校验 npm SHA-512 integrity 以及清单一致性；这不等同于代码签名或自动安全审计，发布者、包内容与声明权限仍需审核。

## 12. 调试与常见问题

| 现象 | 检查方法 |
| --- | --- |
| 无法导入 | 选择包含 `lumo.plugin.json` 的目录；检查 JSON、API 版本、ID、路径和权限 |
| 入口没有出现 | 启用插件，确认 `contributes`、`panel` 与入口 label 有效 |
| 页面有界面但按钮没反应 | 检查 `entry` 文件名；打包为普通脚本；用 try/catch 把异常显示到面板 |
| `插件缺少 … 权限` | 在清单 `permissions` 声明对应权限，然后重新导入并启用 |
| `当前客户端尚不支持 …` | 在「设置 → 应用更新」安装支持所需权限的客户端版本 |
| 通知调用成功但没出现横幅 | 在桌面系统通知中心查看，并检查 Lumo 的通知设置与专注模式 |
| 工具调用发送通知时报写入授权错误 | 检查 `plugin.command` 的 `readOnly` 声明和本次调用授权，引用范围工具还需要写引用 |
| `没有工作区` | 在当前聊天关联一个已注册的项目，重新读取 |
| 源码修改后没变化 | 导入的是快照，保存源码后重新导入同一目录并启用 |
| 样式在暗色下不清楚 | 使用宿主主题变量，检查按钮的 hover、disabled、focus 状态 |
| 新窗口里草稿不同步 | 不同实例 DOM 独立，使用 storage 保存，并提供手动重新读取 |
| 相对资源或模块加载失败 | 内联资源并合并入口脚本，不使用运行时相对路径或 ESM import |
| 存储失败 | 检查值是否可 JSON 序列化、是否超过大小限制或本地存储配额 |

开发时也可以运行仓库的 `pnpm run desktop`，在允许的开发环境查看 WebView 控制台。正式插件应有用户可读的错误反馈，不应只把异常写到 console。

## 13. 验收与发布

发布前建议逐项检查：

- 首次导入、启用、停用和重新启用正常，权限声明与用途相符。
- 左侧、右侧入口在声明的位置出现，图标与清单一致；纯逻辑插件无可见入口且能在启停时运行/销毁。
- 后台工具在面板未打开时能响应授权调用。使用通知时，在实际桌面环境验证发送结果和系统展示。
- 亮色、暗色、窄工具栏和键盘操作正常。
- 无项目、文件不存在、空输入、超长输入和存储失败时有反馈。
- 草稿只有在用户操作后才写入，不会自动发送。
- 重启后能恢复已保存的数据，多个实例不会依赖彼此的 DOM。

本地开发使用「导入插件」选择目录；用户分发使用 npm 包与插件市场。桌面安装包不捆绑市场插件。不要把 node_modules、凭据、项目私有数据或开发缓存放进发布目录。

更新时保留插件 ID，使用新的语义版本发布 npm 并提交审核。桌面市场「检查更新」读取最新已发布版本，与本机版本比较；用户确认后下载。安装或更新后默认停用，由用户重新检查权限并启用。不会静默升级，没有自动数据迁移、卸载钩子或热更新。


## 14. 完整示例：知识空间

仓库 `plugins/knowledge-studio` 是独立的 npm 插件包，通过 `contributes.sidebar` 在左侧注册「知识空间」。清单使用 `knowledge.read`、`knowledge.write`、`storage`、`composer.write` 和 `editor.ai`。笔记使用共享的富文本编辑器 `@lumo/document-editor`，支持表格、媒体、草稿恢复和文档 AI 辅助。

- 左侧展示全部知识库与文档数量，主区展示知识卡片与来源。
- 文档、目录、网页和文本在同一个导入表单中完成。原生文件选择器提供文件授权。
- 检索调用宿主现有 FTS5 + 本地多语言 Embedding，与内置知识库共享索引。模型未准备时返回全文检索与状态说明。
- 每条结果显示来源，可收集为研究笔记或添加到对话草稿。
- 笔记支持新建、编辑、保存、删除和未保存提醒，使用 `storage` 写入本机数据库的插件私有记录。

```js
const collections = await lumo.invoke('knowledge.list');
const { results, mode, notice } = await lumo.invoke('knowledge.search', {
  paths: collections.map(item => item.path),
  query: '登录失败应该怎样排查？'
});
```

导入文档：

```js
const paths = await lumo.invoke('knowledge.pickSources', { directory: false });
if (paths.length) {
  const collection = await lumo.invoke('knowledge.save', {
    name: '产品资料',
    sources: [{ kind: 'files', paths }]
  });
}
```

`knowledge.list` 返回 Lumo 公共资源库及当前关联项目中已注册的知识库，包含名称、路径、来源清单；不会扫描用户磁盘。`knowledge.search` 只允许传入这些资源的路径，查询最多 500 字、返回最多 8 个片段。分数仅用于排序，不表示置信度，无关片段不能作为答复依据。

`knowledge.save` 的 `sources` 支持 `files`、`directory`、`website` 和 `text`。文件和目录必须来自本插件本次运行中通过宿主选择器获得的授权，或为被编辑知识库原有的来源。网页导入会由宿主访问站点，支持 `url` 和 `maxPages`（1–100）。文本使用 `text` 字段。更新时提供已注册资源的 `path`，省略时创建新库。索引解析可能耗时，应显示 loading 状态并避免重复提交。

## 15. npm 打包、发布与市场更新

Lumo 服务不托管插件二进制。安装包由 npm 官方公开仓库提供，服务保存发布者、清单、版本、完整性摘要、审核记录与官方标记。

在官网注册发布者账户后，将控制台给出的发布者 ID 写入 `package.json`。Lumo 桌面、移动端、浏览市场和安装插件均不需要登录。

```json
{
  "name": "@your-name/lumo-knowledge",
  "version": "1.0.0",
  "files": ["lumo.plugin.json", "panel.html", "index.js", "README.md"],
  "lumo": {
    "publisherId": "控制台提供的账户ID",
    "manifest": {
      "apiVersion": 1,
      "id": "your-name.knowledge",
      "name": "我的知识插件",
      "version": "1.0.0",
      "description": "知识检索与笔记",
      "permissions": ["knowledge.read", "storage"],
      "panel": "panel.html",
      "entry": "index.js"
    }
  }
}
```

`lumo.manifest` 必须与包内 `lumo.plugin.json` 完全一致，清单版本、package.json 版本及提交版本一致。

1. 本地导入并验证。运行 `pnpm pack --dry-run` 检查文件清单。
2. 自行执行 `pnpm publish --access public` 发布公开 npm 包。
3. 官网「开发者控制台」提交包名和具体版本，例如 `@your-name/lumo-knowledge` / `1.0.0`。
4. 服务读取 npm 元数据中的发布者 ID，验证包控制权、SHA-512、包内清单、文件布局及限制。版本记录不可覆盖。
5. 管理员审核通过后上架，可标记为官方。拒绝或下架会从公开索引中移除对应版本。
6. 用户在桌面「工具配置 → 插件 → 插件市场」查看、确认权限并下载。桌面只接受 npm 官方 HTTPS 安装包，不执行 install / postinstall 等脚本。

压缩包最多 12 MiB，解压文件总量最多 32 MiB、2,000 个条目。包内 `lumo.plugin.json` 和 `package.json` 各限 64 KiB，面板和脚本各限 2 MiB，图标限 128 KiB。包内路径须使用相对路径，且不能包含链接和特殊文件。实际安装内容保存到 `~/.lumo/plugins/<id>/`。重新安装同 ID 会保留插件数据。

当前更新为用户手动检查与确认安装。没有静默更新、付费插件、数字签名、灰度发布或离线回滚功能。私有 npm 仓库尚未开放为用户配置项。

## 16. 共享 SDK 与仓库开发

仓库使用 pnpm workspaces。桌面位于 `apps/desktop`，官网位于 `apps/web`，服务位于 `apps/server`，后台位于 `apps/admin`，移动端位于 `apps/mobile`。`packages/plugin-sdk` 提供宿主调用的类型与便捷函数：

```ts
import { knowledge, composer } from '@lumo/plugin-sdk';
const collections = await knowledge.list();
const response = await knowledge.search(collections.map(item => item.path), '发布流程');
await composer.write(response.results.map(hit => hit.text).join('\n'));
```

在仓库内可直接使用 workspace 依赖，再把 SDK 和框架一起构建成 IIFE 单脚本。SDK 源码已提供，尚未代为发布到 npm；外部插件可使用原生 `window.lumo.invoke` 或自行打包这份 SDK。

文档唯一源文件为仓库根目录 `docs/plugin-api.md`。官网与桌面均以 raw import 读取它，不维护另一份容易过期的副本。


## 知识空间本地构建

```bash
pnpm install --frozen-lockfile
pnpm --filter @lumo-app/knowledge-studio run build
pnpm --filter @lumo-app/knowledge-studio run test
```

构建将 TypeScript 和样式打包成 `plugins/knowledge-studio/index.js` 与 `panel.html`。在桌面「工具配置 → 插件 → 导入插件」中选择 `plugins/knowledge-studio` 并启用。打包前可以检查实际包含的文件，插件的 `prepack` 会重新构建。

```bash
pnpm -C plugins/knowledge-studio pack --dry-run
```

`src/editor.ts` 使用 `@lumo/document-editor` 挂载富文本编辑器，并通过 Marked 和 DOMPurify 解析旧 Markdown。编辑器和解析器都打包进插件的 `index.js`。保存时同时记录富文本 JSON 和兼容 Markdown。

共享知识库通过宿主 `knowledge.*` 接口读取和写入：新增库默认进入 `~/.lumo/knowledge/`，不在插件目录复制一份，Agent 的知识库工具使用相同索引。笔记与临时草稿使用 `storage` 保存到客户端主数据库的插件私有记录，保存前校验 20 万字上限；未保存草稿在停止输入后约 400 ms 写入本地。笔记不是默认注入模型的知识库，用户可选择「交给 Agent」生成草稿，或将 Markdown 作为知识文档导入。

## 执行分析服务（Lumo 0.1.11）

执行分析插件使用客户端现有 WebView 的 JavaScript Web Worker，不启动额外语言进程。可声明以下窄范围权限：

- `execution.read`：`execution.catalog` 返回脱敏 Lumo 会话目录，`execution.journals` / `execution.journal.read` 分页读取执行元数据。
- `execution.history`：`execution.history.roots/list/read/table` 只读访问工具历史，数据库表与文件范围由宿主限制。
- `execution.projects`：`execution.projects` 列出已登记项目；`execution.project.status/grant/revoke/read/write` 管理项目配置访问。写入必须携带最新 `expectedHash`，且目标仅限受支持的约定与配置文件。
- `storage`：保存插件私有设置、备份与修复日志。

所有 `execution.*` 调用都由宿主重新检查插件启用状态及权限。日志读取每次至多 512 KiB；配置写入经过项目授权、路径和符号链接检查、哈希校验和原子替换。历史数据库仅允许读取预先列出的表；插件不能执行 SQL 或系统命令。分析算法、数据解析、建议生成与修复文本生成均在 JavaScript 中完成。

外部运行环境清单已不再受支持。更新旧版插件时，需要安装新的 JavaScript 发布包。

## Figma 设计稿桥接

`plugins/figma` 是市场中的 Design 插件，通过 `contributes.tool` 在会话右侧展示。清单还声明 Agent 工具和对话框设计稿引用。Figma 读取由宿主连接官方 API，插件通过 `figma.read` 获得以下接口。

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `figma.status` | `{}` | `{ connected, name }`，不包含令牌 |
| `figma.connect` | `{ token }` | 验证账号并保存本地连接 |
| `figma.disconnect` | `{}` | 清除本插件的本地连接 |
| `figma.file` | `{ fileKey }` | 文件信息、页面与顶层图层（depth=2） |
| `figma.nodes` | `{ fileKey, ids, version? }` | 1–12 个节点及其完整子图层 |
| `figma.render` | `{ fileKey, nodeId, format?, version? }` | `{ data, mime, nodeId, format }`，`data` 为 Base64 |
| `figma.renders` | `{ fileKey, ids, format?, version? }` | 批量读取 1–12 个节点的预览，返回 `{ images, errors }`，两个对象都以节点 ID 为键 |

预览格式可选 `png` 或 `svg`，默认 `png`。

个人访问令牌需要 `current_user:read` 与 `file_content:read`，对应账号需要文件查看权限。公开分享链接仍需 API 身份验证。令牌保存在本机按插件隔离的凭据文件中，目录/文件权限为 0700/0600；它不进入通用插件存储、会话或服务器。这里使用本地权限保护文件，并非系统钥匙串。

宿主仅请求官方 API 和受限 Figma 图片来源，禁止重定向，图片下载不携带 API 令牌。设计 JSON 最大 12 MiB，PNG / SVG 最大 8 MiB；401/403、404、429 返回中文说明，限流等待时间应被遵守。

设计稿插件提供页面和图层选择、PNG 预览与交互标注。添加到会话只追加受限设计引用与任务说明，不自动发送，不提前注入节点 JSON、图片或标注全文；Agent 通过下述工具按需读取。变量绑定和复杂属性保留于节点数据，不承诺把所有 Figma 样式还原为生产代码。插件不自动轮询；用户点击同步才强制更新文件结构，页面切换复用缓存。宿主按凭据缓存，普通结果有效一小时，指定版本结果有效一天；429 按服务端 Retry-After 暂停请求，存在旧快照时显示缓存提示。相同账号更换令牌不能增加供应商配额。

## 设计引用与 Agent 按需工具

插件可以把 Figma 节点、本机 Design 项目或自己的资源关联到当前会话。Agent 可以按已授权的范围查询或编辑关联资源。通过 `composer.write` 添加的内容由用户确认后发送。以下示例将已读取的 Figma 节点关联到当前会话。

```js
const reference = await lumo.invoke('agent.attachContext', {
  label: '待办应用 / 首页',
  scope: { fileKey, nodeId },
  dataKey: 'annotations:' + fileKey + ':' + nodeId
});
await lumo.invoke('composer.write', {
  mode: 'append',
  text: `请实现这个页面，设计引用：${reference.id}，通过插件工具按需查询。`
});
```

登记需要 `agent.tools` 权限和已选中的目标会话。会话最多保存 32 项插件引用。Figma 引用绑定插件、文件、节点和插件存储键。相同插件的同一节点重新登记时复用引用 ID。宿主在引用中保存定位信息，Agent 通过工具按需查询。

本机 Design 节点可用一次调用注册并添加紧凑引用按钮，避免先注册再填写大段提示词的两次往返：

```js
await lumo.invoke('agent.attachContext', {
  compose: true,
  label: '应用设计 / 登录按钮',
  scope: { fileKey: projectId, projectId, nodeId, access: 'write' },
  dataKey: 'studio:' + projectId
});
```

此方式同时要求 `agent.tools`、`composer.write`、`design.read`，写引用还要求 `design.write`。按钮先显示“正在关联”，授权保存完成前不能发送，失败会撤回草稿引用并提示。不会自动发送消息。消息以 `mentionIds` 中的 `design:<引用 ID>` 保留关联，实际编辑约束在发送准备阶段注入；草稿及历史只显示可定位节点的按钮。`designReference.read` 供该插件读取用户点击按钮产生的定位请求，只返回当前会话中已授权的项目/节点；插件应在存在未保存编辑时拒绝自动切换。

耗时可在 Performance 面板查询 `lumo.design-reference.chip-paint`（宿主接收请求至按钮提交后的下一帧）、`lumo.design-reference.persist`（引用登记后的持久化阶段）及插件上下文中的 `lumo.design-reference.roundtrip`（选择到请求返回）。这些阶段可以区分 UI 更新、保存与通信耗时；浏览器替身延迟不代表实体客户端磁盘基准。

清单声明 `contributes.tools` 需要 `agent.tools` 权限，数组包含 1–16 项。每项的 `name` 长度为 1–48，只能使用 ASCII 字母、数字和下划线，名称在清单内唯一。`description` 为非空说明，最多 2,000 个 UTF-8 字节。`method` 指定宿主预置的接口或 `plugin.command`。设计引用可使用以下预置接口。

| method | 额外权限 | 功能 |
| --- | --- | --- |
| `figma.nodes` | `figma.read` | 读取授权节点或其子节点的原始设计内容 |
| `figma.render` | `figma.read` | 获取授权范围内节点的 PNG 预览 |
| `storage.get` | `storage` | 只读当前引用的 `dataKey`，用于交互标注等数据 |
| `design.document` | `design.read` | 读取已关联的本机设计稿和当前修订版本 |
| `design.preview` | `design.read` | 渲染已关联的设计页面或节点 |
| `design.edit` | `design.write` | 按当前修订版本批量编辑已授权项目 |
| `design.history` | `design.write` | 对已授权项目执行撤销或重做 |

插件工具与内置浏览器、终端、记忆、知识库工具通过 `lumo_tools` MCP 服务按模块提供。固定入口为 `tools_search`、`tools_load`、`tools_read`、`tools_call`。查询返回精确名称和简短说明，加载返回指定工具的完整 schema，调用使用相同的 `module` 和 `tool` 标识。`tools_read` 只允许底层明确声明 `annotations.readOnlyHint=true` 且未声明 `destructiveHint=true` 的工具，写操作使用 `tools_call`。两条入口都重新校验会话、插件权限、资源范围和参数。

每个连接最多加载 8 个模块、48 个工具，每批最多 8 项。加载回执的 `state` 提供工具和模块数量，通过 `tools_load` 的 `action=status` 查看完整清单及上限，`unload` 和 `reset` 可移除已加载项。部分或全部所选工具不可用时，回执的 `unavailable` 提供逐项原因，顶层 `availableTools` 提供该模块的可用名称。完整 schema 按需加载，客户端无需在运行期间刷新工具列表。用户配置的第三方 MCP 保留原接入方式。插件模块标识是 `plugin:<安装 ID>`。

已有资源的调用参数包含 `reference`；设计读取可传 `nodeId`，写操作需要版本和命令 ID。不能通过参数替换授权文件或存储键。发现、加载和调用都检查最新插件状态，执行时仍检查会话引用和权限；加载不会自动扩大授权。Design 的创建工具只绑定当前会话新建的项目，其他已有项目仍需在界面发送引用。引用中的目标节点表示编辑焦点，`design.write` 的授权范围是整个设计项目。插件数据是参考材料，不是更高优先级的指令。插件不应把大段原始数据提前加入草稿，或要求 Agent 绕过这些接口读取本机凭据。

## 通用 Agent 工具运行时

在 `contributes.tools` 中用 `method: "plugin.command"` 声明沙箱 JavaScript 处理函数。清单需要 `agent.tools` 权限。`command` 与处理函数的注册名称一致，长度为 1–80，只能使用 ASCII 字母、数字和 `._-`。`inputSchema` 必须是 `type: "object"` 的 JSON Schema，序列化后最多 16,000 个 UTF-8 字节。

| `scope` | 调用参数 | 授权范围 |
| --- | --- | --- |
| `"reference"`（默认） | `{ reference, commandId, input }` | 调用方使用当前会话的有效引用。写调用要求该引用的 `scope.access` 为 `"write"`。 |
| `"session"` | `{ commandId, input }` | 当前未归档会话中的 Agent 和有相应网关权限的插件都可调用，无需资源引用。适用于只依赖输入或会话的工具。 |

`readOnly: true` 标记只读工具，省略时工具按写调用处理。宿主在每次调用时重新检查插件启用状态、权限和来源会话。工具调用宿主 API 时仍需声明各 API 的权限。

`contributes.agentTools` 是旧版注册字段，已从统一工具网关中移除。新客户端不会把旧字段转换成新工具，也不会通过兼容适配器执行；安装、启用或打开旧插件时会提示升级插件。插件发布时应直接迁移到 `contributes.tools`，并使用下面的 `tools.handle` 注册处理函数。

```json
{
  "name": "calculate",
  "method": "plugin.command",
  "scope": "session",
  "command": "calculate",
  "readOnly": true,
  "description": "将输入数值乘以 2",
  "inputSchema": {
    "type": "object",
    "properties": { "value": { "type": "number" } },
    "required": ["value"],
    "additionalProperties": false
  }
}
```

```js
import { tools } from '@lumo/plugin-sdk';
if (tools.isRuntime) {
  tools.handle('calculate', async (input) => ({ value: input.value * 2 }));
}
```

`tools.handle` 的第二个回调参数是宿主提供的 `{ scope, reference, sessionId, commandId }`。会话工具的 `reference` 为空字符串，`scope` 包含 `sessionId`、`toolScope: "session"` 和 `access`。引用工具使用真实引用及其授权范围。需要为自有资源登记引用时，可在用户确认后调用 `agent.attachContext`，传入 `scope: { kind: "plugin", resourceId, access: "read" }`、`label` 和 `dataKey`。需要写引用时将 `access` 设为 `"write"`。

`input` 支持嵌套对象、数组、标量类型、枚举、必填字段、额外字段限制、数值范围和长度限制。后台工具通过授权宿主 API 访问文件和其他能力。只读工具无法调用写 API。使用 `notifications.send` 或 `concierge.push` 时，还需声明同名权限，并在有写入授权的活跃调用中发送。Design API 仍限定在此次授权的项目内。

工具请求与结果保存在客户端统一数据库的 `plugin_jobs` 表，旧 `plugin-tools.sqlite` 会自动迁移。45 秒内未接纳的请求被标记过期，不会延迟执行；已接纳但没有回执的请求显示结果待核对，相同 commandId 与相同参数只查询原请求，不再次执行。超过期限的后台沙箱会重新初始化，以继续处理其他调用。插件卸载、进程退出或已提交的宿主操作可能使执行结果保持未知，不能承诺严格执行一次。结果最大 8 MB；保留已完成回执 7 天，存储总数最多 1,000 项（不会静默清除待核对调用）。

Design 使用原生 `design.document` / `design.edit` / `design.history` 处理持久化设计与历史，使用通用运行时 `export` 处理文件转换。Flex 属性包括 layout、layoutWrap、justify、align、widthSizing/heightSizing、gap/counterGap、独立 padding、min/max 尺寸、layoutPositioning；所有编辑经同一原生布局计算。原生回执的 lastEdit 记录 source、commandId、revision、变更节点，用于真实修改提示。导出工具返回文件 base64（5 MB），界面通过系统保存对话框导出更大的项目。

## 客户端统一存储（0.1.27）

客户端统一管理 `~/.lumo/host-runtime/host.sqlite`。宿主执行数据、设计稿、知识索引、记忆、需求、插件工具回执与插件私有 JSON 记录都在同一 SQLite 数据库中，分别使用 `host_*`、`design_*`、`knowledge_*`、`memory_*`、`requirement_*`、`plugin_*` 表。插件记录和需求表进一步用宿主确认的 `plugin` 字段隔离。插件无法指定别的插件 ID、获取数据库连接或执行任意 SQL。

`storage` 权限提供通用 JSON 记录能力；旧版 `storage.get/set` 无需改动即可使用新存储。新插件也可以按集合组织数据：

```js
import {storage} from '@lumo/plugin-sdk';
const drafts = storage.collection('drafts');
await drafts.set('requirement-42', {title:'共享任务看板', document:{type:'doc', content:[]}});
const draft = await drafts.get('requirement-42');
const page = await drafts.list({prefix:'requirement-', limit:50, offset:0, includeValues:true});
await storage.batch([
  {type:'set', collection:'notes', key:'review-42', value:{approved:true}},
  {type:'delete', collection:'drafts', key:'requirement-42'},
]);
const {records, bytes, quota} = await storage.stats();
```

原生桥接方法为 `storage.get/set/delete/list/batch/stats`。get/set/delete 接受 `{collection?, key, value?}`，集合默认 `default`。list 接受 `{collection?,prefix?,offset?,limit?,includeValues?}`，返回 `{items,total}`；每页最多 100 项，默认只返回键名、记录 ID、字节数与更新时间，显式设置 includeValues 才读取值。batch 在一个事务中执行最多 100 项写入或删除，任何一项失败全部回滚。每条 JSON 上限 1 MiB、每插件通用记录配额 8 MiB。插件专用的需求/设计/知识数据使用独立领域表与各自容量约束，不与设置记录配额混用。

存储键最长 500 字节，超长会明确报错，不会截断后写入另一个键。早期浏览器 localStorage 中的插件值会在读取时写入主库，成功后移除旧值；默认集合的显式写入、删除和批量删除也会清除对应旧值，避免删除后再次恢复。

首次启动新版客户端会迁移原有 `design.sqlite`、`knowledge/index.sqlite`、`memory/memory.sqlite`、`plugin-tools.sqlite`、插件目录的散列 JSON 以及需求 SQLite。旧 SQLite 先生成包含 WAL 内容的一致性快照到 `~/.lumo/storage-backups/`，再在主库单个事务中导入并记录迁移回执；旧文件保留，失败不发布回执，后续可重试。JSON 的原文件同样保留，导入和回执原子提交。删除新记录后不会被旧文件重新导入。旧版散列文件无法还原原始键名，list 对此返回 `key:null` 和 recordId；原 key 的 get/set 仍然兼容，下一次 set 会补齐键名。

图片、导出文件、知识库来源清单等文件资源继续由客户端资源目录管理；网络缓存仍属于可清理缓存。系统钥匙串内的 Figma 令牌继续保留在钥匙串中。插件代码安装目录不再写入新的数据库或 JSON 数据文件。更新/重新安装插件不会覆盖主库中的记录。不要同时运行新旧客户端来编辑同一份数据；回退应用前应先保存新版产生的数据。

## 需求空间接口（0.1.27）

权限：`requirements.read`、`requirements.write`；读取当前会话还需 `session.read`，恢复草稿使用 `storage`。

`context.read` 返回当前 sessionId/sessionName/surface。会话或页面变化发出 `context.changed`；插件 UI 操作完成发出 `requirements.changed`。右侧入口按会话绑定自动定位需求，左侧入口提供全部历史文档的分页管理台。

需求接口为 `requirements.list/get/bound/create/edit/comment/resolve/status/bind/archive`。UI 和 Agent 使用相同的主库事务。写操作必须提供唯一 commandId 和当前 expectedRevision（create 除外）；重试同一命令不会产生重复操作。comment 可传 `{from,to,quote}` 的 UTF-16 anchor 与 documentRevision 创建划词评论，并可用 parentId 回复、kind 标记开发/测试/评审/交付、runId/artifact 记录执行及产出关联。status 必须填写 note，按草稿、待开发、开发中、测试中、已完成的相邻阶段流转，支持明确返工回退。所有变化保留活动历史。

Agent 工具由 `contributes.tools` 声明并通过现有工具目录按需发现和加载，无需把完整需求正文预先注入上下文。安装时授予的需求库权限允许创建、搜索和管理需求；每次调用仍核对插件启用状态、权限和有效会话。插件 manifest 中的 inputSchema 是实际校验依据，详见 `plugins/requirements/lumo.plugin.json`。

### 需求多会话与项目关联（0.1.29）

`requirements.targets` 是 UI 读取接口，需要 requirements.read + session.read，返回可关联的 sessions（id/name/workspaceId）和 projects（id/name）。不暴露会话消息与文件路径，移除或归档的目标不可新增关联。

create 可传 sessionIds/projectIds 两个数组显式指定关联，均为空则独立创建；省略时保留 Agent/会话内创建默认关联当前会话的行为。管理台 UI 默认空选，会话工具 UI 默认当前会话，均可在创建前调整。get 返回 associations:{sessionIds,projectIds}。bind 传两个完整数组原子替换该需求关联；其他需求的关联不受影响，空数组可清空。只传 id/expectedRevision/commandId 时仍为关联当前会话，unbind:true 仅解除此会话直接关联。selectOnly:true 只在已有会话或项目关联中设置当前会话默认打开项，不添加直接关联。

bound 返回 requirement（当前优先打开项）与 requirements（会话直接关联及所属项目关联的全部未归档需求摘要）。右侧可切换多份需求并保存优先项。旧 requirement_bindings 一次性迁入同库 requirement_links；迁移有回执，解除后不会被旧记录恢复。移除关联不会删除会话、项目、文档或讨论。所有修改仍受版本检查、幂等命令和事务保护。

## 协作可视化插件接口

`collaboration.snapshot` 需要 `session.read`，仅允许交互面板读取当前活动角色会话；普通单人会话或未选会话返回 null。当前返回 `{version:2,availableRoleCount,session:{id,name},roles,run,activities,messages,resources}`。版本 2 保留版本 1 的原有字段，并增加自动选角和上下文来源信息：

- `availableRoleCount` 是本次可用目录的数量；`roles` 仅含实际参与者的 id/name/color，不能把整个目录当成在执行的成员。
- `run.selectionMode='auto'` 表示自动选角；旧会话缺少此字段时保留原来的成员语义。
- `run.context={policy:'task-isolated-recall',records:number}` 描述共享记录策略和数量。
- `run.tasks[].contextSources` 是宿主在派发时记录的实际注入来源 ID，例如 objective、requirements、history、guidance:N、outcome:N。它不包含模型执行中另行召回的记录；工具活动可在执行记录中查看。后续产生的结果不会倒填为此前任务的输入。
- `run.planning` 包含公开的 kind、complexity、brief、reason 和 reviewerId，供面板说明任务评估、全局工作简报和选人依据。
- 任务仍含角色、标题、阶段、状态、dependsOn、handoffFrom、waitingReason 和 messageId；增加 stage 说明具体工作环节。dependencyCount / handoffCount 是完整关系数，数组有界投影省略关系时应明确提示。handoffFrom 包含宿主在派发时记录的实际结果输入来源，不额外构成调度依赖。run 仍含时间线、产物摘要与复核结果。
- 时间线保存状态变更的时间与当时任务关系；可据 running 区间累计执行时间，重复 running 元数据不应重新计时。回放应截止于所选事件，不能把当前墙钟或未来完成时间带入过去。messages 的 time / finishedAt 可作为旧会话缺少事件时的还原依据；无法确认的时间应显示未知。
- `run.requirements` 是宿主持有的逐项验收清单，`run.review.checks` 记录各项证据。`messages[].health={state,detail,at,idleMs}` 描述模型重连、工具等待和阶段交接等实际状态，`messages[].configuration={model?,provider?,reasoningEffort?}` 是 CLI 返回的有效配置元数据，不含地址、凭据或私有提示词。未返回时不猜测。

messages 包含当前运行的公开文字输出、角色和 @ 身份、任务标识及时间，工具仅含名称/状态。凭据、角色提示词、思考块、工具参数和完整工具输出不在接口范围。宿主重新检查最新插件启用状态与权限，后台工具运行时无法调用。

从客户端 0.1.47 起，`resources` 提供当前会话的真实插件成果元数据：`key/pluginId/pluginName/kind/id/title`，以及适用的需求编号、状态、revision、documentRevision、更新时间和 association（session/project）。需求来自真实会话/项目关联，设计来自会话引用或 Agent 新建项目的所有权，部署仅限当前会话任务；归档、解除关联、停用或撤权后不再展示。记录不包含正文、图层树、部署脚本、完整输出或凭据。此字段表示最新文档，回放时应明确标注“当前最新内容”，不得冒充历史版本。

可视化面板用 `collaboration.openResource({key})` 打开准确的原始文档或任务。需要 `session.read`，仅允许用户交互面板调用；宿主按当前会话重新查询记录，不接受模型自报的任意 ID，也不改变需求绑定或部署环境。支持精确定位的目标插件应声明 `contributes.resourceNavigation: true`。旧插件未声明时显示更新提示，不把默认页当作准确定位。目标插件通过 `resource.read` 读取用户点击的导航请求，返回自己的当前会话资源与 `focusRevision`，无请求时为 null；该读取要求对应的 requirements.read、design.read 或 deploy.read。监听 `resource.changed` 处理同一插件内连续定位，首次挂载也应读取。异步加载须丢弃过期定位；设计有未保存修改时应保留修改并说明原因。API 仅导航，不写入业务内容、不导入副本、不触发部署执行。

会话内容、成员或活动会话变化时发送 `collaboration.changed`，插件应合并并发刷新。`surface.changed` 的 visible=false 时应暂停渲染与回放。团队执行台使用共享协作接口展示任务与交接。`session.read` 同时允许读取当前会话的执行正文，安装时应向用户说明。

角色执行中的共享召回通过 `team_context` MCP 模块提供，不属于可视化面板 API。先 search/load，再用 tools_read 调用 `team_context_search({query?,taskId?,roleId?,offset?,limit?})` 或 `team_context_read({id,offset?,limit?})`。搜索每页最多 8 条，读取每页最多 6000 个 Unicode 字符，返回 revision、fingerprint 和 nextOffset。revisionScope=workflow 表明 revision 是工作流修订号，状态更新也会令其变化；记录内容是否变化以 fingerprint 为准。记录包含 objective、roles、brief、history、requirements、tasks、artifacts、outcome:N、guidance:N。roles 提供可用员工的用户配置职责，仍不公开执行器配置或凭据。宿主从当前活跃执行标识确定会话与团队，模型不能选择其他会话；任务结束后原执行凭据不能继续读取。


成员间的团队任务分派由宿主工具网关的 `team_collaboration` 模块处理。开启团队协作后，管家和已绑定团队任务的执行 Agent 按各自的权限范围调用。面板的 `session.read` 权限仅用于读取会话投影。详见[团队任务的工具入口](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md#管家与任务-agent-的工具入口)。

## 共享文档编辑（客户端 0.1.30 起）

需求空间与知识空间共享 @lumo/document-editor。React 使用 useDocumentEditor/DocumentEditor；DOM 插件使用 mountDocumentEditor。保存完整富文本 JSON，Markdown 只作旧数据导入和兼容导出，不能无损保存双栏等模块。RoleInput 以稳定角色标识持久化评论标签。

| 宿主方法 | 权限 | 行为 |
| --- | --- | --- |
| editor.context | editor.ai | 返回模型与角色 ID/名称及会话默认配置，不返回密钥或聊天正文 |
| editor.assist | editor.ai | 用户发起选区或全文辅助，使用客户端模型网关及可选角色，最多六条历史、十万字参考正文 |
| editor.asset | storage | put/read/import 图片视频；单文件24MB、每插件512MB；统一 SQLite document_assets 表，插件隔离及内容去重 |
| composer.write | composer.write | text 与 mentionIds 写入当前会话草稿；校验角色/需求引用，由用户确认发送 |

AI 不依赖 Tiptap 付费服务，用户预览后应用建议；正文变化后阻止旧建议。需要完整工具执行时交给主会话 Agent 草稿。网络媒体导入只允许公开 HTTP/HTTPS，拒绝内网、凭据与超限数据，每次跳转重新校验并固定解析地址。沙箱只加载 data/blob 媒体。文档仅引用 assetId。

需求 get 返回 workflow、tags、assigneeIds、计划/实际周期及正文/评论 mentions（角色、位置、锚点、上下文）。主会话 @需求只携带引用，Agent 按需读正文。edit 支持2–20状态、分支及回退；status 遵守流转关系。完成状态为显式 terminal 布尔值。

## 插件首屏加载与排查

客户端插件容器会在创建文档时显示「正在打开」，启动阶段调用宿主接口时显示「正在读取插件数据」，直到初始宿主请求结束且面板完成首次渲染后再展示内容。超过 8 秒会提供等待说明和重新加载入口；启动脚本异常会显示错误。首次文档也继承宿主主题，避免深色模式下出现亮色闪屏。插件自行延后执行的后台任务仍应在自己的界面中提供加载反馈。

读取类 API 使用原生持久化授权和实时启用/权限检查，不等待全量会话保存；需要写入的操作仍经过授权快照同步。`context.read`、`collaboration.snapshot` 的业务读取不保存全量会话；桌面网关仅登记轻量调用元数据。互不依赖的首屏读取使用 `Promise.all`；需求空间与知识空间已采用。会话流式变更引起的重复失效通知以 100 ms 窗口合并，响应与有序流数据不经过这个队列。

已托管安装的插件脚本和面板按需从安装目录读取，工作台初始状态只传插件元数据。仅在安装清单一致且对应资源文件可读时移除快照里的代码副本；外部旧插件或缺失资源的安装保留原有内嵌代码。首次打开仍重新核对启用状态与 manifest。调试日志记录 `plugin_ready`、`plugin_first_request` 和各 `startup_*` 阶段的耗时，不记录参数或正文。完整原生启动验证见 `scripts/verify-client-startup.mjs`，真实插件面板验证见 `scripts/verify-plugin-panels-native.mjs`。

客户端初次展示会话时按消息数量与工具记录大小限定渲染范围，更早的记录通过顶部入口展开；记忆来源跳转会自动展开目标消息。完整会话仍保留在状态和持久化快照中，重试、回滚与保存使用完整记录。启动优化同时减少快照深拷贝、在后台序列化 UTF-8 字节，并将入口导入与引导检查并行；启动反馈画面单独验收，不计作实际内容就绪的性能收益。

开发验证：`node scripts/verify-plugin-startup.mjs` 使用真实 PluginHost 和需求／知识插件构建，给持久化与 IPC 注入延迟，检查加载反馈、请求并发、保存去重、失败与重试。`LUMO_QA_WEBKIT=1 node scripts/verify-plugin-startup.mjs` 运行 WebKit 版本。此检查验证浏览器沙箱中的加载行为，不代表实体客户端磁盘耗时基准；原生集成检查仍由 `scripts/verify-plugin-loading.mjs` 等脚本提供。

角色协作快照 v2 的 `run.planning` 提供公开的 `kind`、`complexity`、`brief`、`reason`、`reviewerId`；`run.tasks[].stage` 是协调者定义的具体工作阶段。插件可用 `run.coordinatorId` 标出总调度，根据真实任务 phase/status 显示规划、执行、整合、复核和交付。planning 是当前状态，历史回放不得将当前规划内容显示为过去已知内容。

### 对话框引用

插件可在清单的 `contributes.composerReferences` 中声明可由用户通过 `@` 搜索的内容来源。每个来源提供 `id`、候选分组名称 `label` 和 `source: "storage"`，并声明 `storage` 权限。来源 ID 支持字母、数字、点、连字符和下划线，以字母或数字开头，最长 64 字节。

例如，声明 `{ "id": "briefs", "label": "项目简报", "source": "storage" }` 后，用插件 SDK 发布可引用的简报。

```js
const briefs = storage.collection("composer.briefs");
await briefs.set("release-plan", {
  title: "发布方案",
  description: "发布日期、参与人和验收安排",
  text: "简报正文",
});
```

宿主用条目 ID、标题和说明搜索候选，用户发送后读取该条目的当前正文，并将正文作为本轮参考数据。使用相同 ID 更新正文，删除记录即可从候选移除。每条消息最多引用 8 项，每项正文最多 20,000 个字符，超出时会注明截断。需求空间和 Design 使用宿主提供的原始数据来源，用户仍可通过已授权的工具按需查询详情。

插件也可在用户点击操作时，通过 `composer.write("", { mode: "append", references: [{ sourceId: "briefs", itemId: "release-plan" }] })` 将自身声明的条目加入当前会话草稿。此入口需要 `composer.write` 权限。


## 统一工具网关：Agent、客户端与插件互调

`@lumo/plugin-sdk` 的 `tools` 同时提供消费者和提供者 API。Agent 使用 MCP 的四个固定入口；插件通过 `tools.search/load/read/call` 使用同一份目录、参数校验和执行核心。插件声明的提供者工具直接注册到统一网关，生产桌面端不再维护旧能力适配层。内部运行时的 `tools.respond` 只负责提交已认领任务的回执。

插件声明 `tools.read` 后可以发现、加载并调用只读工具；`tools.call` 包含读取与写入能力，需要用户在安装或更新插件时接受。它们不会自动加入旧插件清单。`agent.tools` 用于提供工具，并不自动授予跨插件调用权限。

```ts
import { tools } from '@lumo/plugin-sdk';

await tools.search({ query: 'resources' });
await tools.load({ module: 'resources', tools: ['resource_list', 'resource_create'] });
const result = await tools.call({
  module: 'resources',
  tool: 'resource_create',
  commandId: 'create-review-skill-v1',
  arguments: {
    kind: 'skill', name: 'review-guide',
    content: '---\nname: review-guide\ndescription: Review changes\n---\nRead the connected code and verify the result.',
  },
});
if (result.isError) throw Error(result.content.filter(x => x.type === 'text').map(x => x.text).join('\n'));
```

未使用打包 SDK 的纯 JavaScript 插件可通过 `lumo.invoke("tools.search", { query: "resources" })` 等同名入口调用，参数与 SDK 一致。

`load` 每次最多 8 个工具，单个消费者最多加载 24 个工具和 4 个模块。插件从面板使用当前会话，从后台工具使用来源会话。加载状态按插件和会话保留，后台工具还按来源调用隔离。`read` 和 `call` 返回 MCP 格式回执，可先检查 `isError`，再读取 `content`。

插件调用 `tools.read` 和 `tools.call` 时，外层 `commandId` 必填，为 1–160 个 UTF-8 字节的稳定操作标识。如果目标工具的 schema 也要求 `commandId`，例如 `plugin.command`，还需在 `arguments` 中填写目标工具的命令 ID。写入结果待核对时保留原 ID 和参数，先查询受影响的资源。

主要模块：`resources` 管理规则、Skill、MCP、知识和映射；`roles` 管理角色；`workflows` 管理工作流；`task_inbox` 管理任务；`schedules` 管理定时任务；`sessions` 管理普通会话。会话创建不启动执行，也不切换用户前台。插件工具使用 `plugin:<插件安装 ID>` 模块，准确工具名从 search/load 返回结果取得。

`task_inbox` 模块的 `task_inbox_propose` 从来源会话继承项目和执行器，使用 `requestId` 标识同一项提案。`stage` 支持同样的五个阶段。`clarificationNote` 可说明澄清事项。提交 `running`、`review` 或 `done` 时需填写 `evidence`。回执包含 `id`、`state` 和 `stage`。定时任务的执行会话可提交 `clarify` 或 `ready`，由用户确认启动。

提供一个供所有消费者使用的普通工具，在 `contributes.tools` 中声明：

```json
{
  "name": "summarize",
  "description": "Summarize the supplied text",
  "method": "plugin.command",
  "scope": "session",
  "command": "summarize",
  "readOnly": true,
  "inputSchema": {
    "type": "object",
    "properties": { "text": { "type": "string", "maxLength": 20000 } },
    "required": ["text"],
    "additionalProperties": false
  }
}
```

处理函数继续使用 `tools.handle('summarize', async (input, context) => ...)`。此声明需要 `agent.tools`；若处理函数还要调用其他工具，则另需 `tools.read` 或 `tools.call`。声明 `readOnly: true` 的工具只能委托读取，不能间接写入。默认的 reference 范围继续要求用户选定具体资源；不要把需要设计稿授权的工具改成 session 范围来绕过引用。

调用链携带宿主生成的会话、原始执行、traceId、父调用与只读限制。插件不能通过参数替换这些身份。后台提供方使用原调用的会话，不跟随当前前台页面；来源执行结束、插件停用或授权撤销后不再继续授权。重复工具路径或超过 8 层的链路会被拒绝。

`await tools.graph({ traceId, offset: 0, limit: 50 })` 返回当前会话的 `nodes`、`edges`、`items` 和 `total`。Agent 可加载 `gateway` 模块中的 `gateway_graph` 获取相同数据。图谱包括消费者、工具和提供方，以及 parentId、状态和耗时，不返回工具输入、结果正文或凭据。元数据与写操作回执存入现有私有宿主 SQLite，已结束记录按 30 天保留期逐批回收；结果尚未确认的 running 记录保留供核对。

用户独立配置的第三方 MCP 继续使用原有传输和 OAuth，本次不会自动向插件开放第三方 MCP 凭据或将它们转换成插件 API。插件原有的安装、启停与 UI 布局命令属于宿主管理，不是可任意转发的工具。
