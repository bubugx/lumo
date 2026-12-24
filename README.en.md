<div align="center">

# Lumo

### Bring an idea to you and your AI team.

A local-first AI workbench for your agents, models, projects, and tools.
Keep requirements, execution, review, and deliverables connected, and follow
up from another computer or your phone.

[简体中文](README.md) · [Download](https://lumo.org.cn/download) ·
[GitHub Releases](https://github.com/bubugx/lumo/releases) ·
[Website](https://lumo.org.cn) · [Contributing](CONTRIBUTING.md)

</div>

![Lumo native desktop: project conversations and a deliverable preview](docs/assets/readme-20261216/workbench.png)

Example workspace in the native desktop app.

## What Lumo focuses on

If you are comparing Orca, T3 Code, and Lumo, these are Lumo's design choices:

- **Organize work around a task.** Start with a message, a file, or a project.
  Follow a conversation as a task, turn a separate action into a new task,
  and attach requirements, designs, and other resources for review.
- **Keep your choice of agent and your existing context.** Use CLI accounts
  and model configurations you already have. Import conversation history,
  MCP configurations, skills, and rules, then continue the work.
- **Make collaboration traceable.** A coordinator selects roles and arranges
  dependencies and file scopes. Roles work in separate contexts, share
  relevant handoffs, and review deliverables before completion.
- **Keep the execution environment explicit.** Projects and scheduled work
  remain on their owning computer. Authorized devices can follow the
  original conversations, tasks, approvals, and results.

## Get started

1. [Download Lumo](https://lumo.org.cn/download) for macOS Apple Silicon / Intel
   or Windows x64. Android is available as a preview; iPhone and iPad can use
   the [mobile web app](https://lumo.org.cn/mobile/). Follow the download page
   for current platform availability and installation instructions.
2. The first-run setup detects existing tools and configurations. Confirm an
   agent, account, and model, or use the installer and account connection steps.
   If you have an API key, setup helps select a compatible executor. Choose
   **从其他 Agent 导入** to preview and migrate existing MCP tools, Skills,
   rules, and conversation history from another agent. You can skip
   and return through **Settings → General → 开始设置**. Integrations include Codex,
   Claude Code, Gemini CLI, OpenCode, Cursor, Kimi, Qwen Code, Kiro CLI, and Pi.
   Use **其他连接方式 · A2A** for a remote agent.
3. In the workbench, choose **体验示例** to create a Markdown checklist or start
   your own task. The optional example uses a separate single-agent conversation
   with approvals. It uses your selected provider's allowance when you start it;
   setup does not automatically run model probes or replay the example.
   To group work by project, use **添加项目** in the sidebar. Choose one or
   more directories, drop local files or folders into the project form,
   or enter a name for a project that uses Lumo-managed storage.
4. Inspect execution, questions, approvals, and deliverables in the workbench.
   Choose **打开成果** after the example finishes. Progress survives reloads
   without sending another example. The optional feature tour is available at
   **Settings → General → 了解功能**.
   When you need task coordination, open **Lumo 管家** (Lumo concierge) or select `@lumo` from
   the mention menu in a single-agent chat to assign project work and track
   the resulting tasks. Name an existing task to continue it with new instructions.
   [Illustrated user guide](docs/user-guide.md)

> Review this project's main user flows. Suggest improvements in priority
> order and define acceptance criteria. Complete the analysis first and wait
> for my confirmation before editing files.

<details>
<summary>Run from source</summary>

Install Node.js 22.13+, pnpm 10.33.0, stable Rust, and the Tauri 2 dependencies
for your platform. From the repository root, install dependencies and create
the local configuration on first setup.

```sh
pnpm install --frozen-lockfile
cp .env.example .env # First setup only
```

In PowerShell, use `Copy-Item .env.example .env` for the first setup. Start
the API and native desktop app in separate terminals at the repository root.

```sh
pnpm run dev:server
pnpm run desktop
```

`pnpm run dev` previews the frontend. Native agents, terminals, and file
operations need the desktop application. [Local development](docs/local-development.md)

Official installers use Lumo's public services. You can host the API, device
relay, plugin catalog, and update services yourself and build the corresponding
clients. [Self-hosting](docs/self-hosting.md)

</details>

## Continue existing work

- **Import agent history.** Preview supported local records, select
  conversations, associate a project, and continue from the imported context.
  Original records remain intact; updated imports create separate copies.
- **Connect conversations and tasks.** Keep the source conversation, related
  resources, execution, and delivery review together on the task board.
- **Connect remote agents and tools.** Use `@` in a single-agent conversation
  to select an A2A agent. With permission, agents that support Lumo tools
  can list, add, or update A2A connections and configure static MCP servers.
- **Hand off between agents and roles.** Choose the agent, model, or role for
  the next step. Native continuation and context restoration depend on the CLI.
- **Keep memory with sources.** Review preferences, project conventions, and
  summaries alongside their evidence. Confirm, pin, disable, or delete entries.
- **Restore supported checkpoints.** Preflight files and agent context and
  retain a rescue snapshot. Combined file/context recovery currently supports
  macOS and Linux and is limited to supported execution modes.
- **Reuse a workflow.** Continue a goal with `/goal`, repeat checks with
  `/loop`, or edit reusable workflows with an agent or the workflow canvas.

History import does not replay old tools or restore the original running process.

## Roles, handoffs, and review

Describe a goal in role mode or address a role with `@`. Roles can use different
agents, models, and account instances. The coordinator arranges dependencies;
work without file conflicts can run in parallel. Handoffs retain their sources,
and delivery review can lead to another round of fixes.

The team console shows role execution, dependencies, waiting reasons, handoffs,
and artifacts.
[Role catalog](docs/role-catalog.md)

<details>
<summary>View the team console and shared handoffs</summary>

![Native Lumo team console showing saved collaboration and handoff records](docs/assets/readme-20261216/collaboration.png)

</details>

## Computers and mobile access

On the host, generate a QR code or pairing code in **设置 → 设备与协作**
(Settings → Devices and collaboration). Scan the QR code with your phone or
paste the pairing code on another computer. Device connections use end-to-end
encryption. Select **允许配对与桌面控制** (Allow pairing and desktop control) only for a device
you trust. It can reconnect without asking again.

**Remote desktop** starts when you select **更多 → 控制电脑桌面** under **设备** on
your phone or **已添加电脑** on another computer. You can see the entire
primary display, switch apps, click, drag, and type. Keep the Mac or Windows
host online and unlocked with Lumo running. Collaboration-only pairings need explicit
desktop access on the host.

**允许 Lumo 远程连接** (Allow remote Lumo connections) is off by default.
Turning it off leaves authorized desktop control available. Turn it on at
the host to use the **管家** tab on mobile to assign work, or continue a
conversation, send attachments, handle approvals, and manage tasks and
schedules from another computer. You can also distribute tasks across
computers and collect the results. Projects, tools, and execution stay on
each computer. Project files do not sync automatically.
[Device guide](docs/user-guide.md#设备连接与多电脑协作) · [Mobile guide](docs/mobile.md#配对)

## Plugins and recurring work

The [plugin catalog](https://lumo.org.cn/plugins) includes requirements, Design,
Git hosting, knowledge, deployment, workflows, the team console, and execution analysis. Built-in tools generate and preview Word,
PowerPoint, and Excel files. MCP servers, skills, rules, and knowledge resources
can be shared globally or attached to a project.

Install plugins in **工具配置 → 插件** (Tool settings → Plugins) and review their
permissions before enabling them. Plugins run in isolated native WebView
sandboxes to limit the impact of a plugin failure. Enabled logic-only plugins
start in the background after the desktop app loads. Plugin-provided Agent tools
start on demand. Background instances run while Lumo is open and stop when you
quit. Enabled plugins that declare the notification permission can send local
system notifications under their own name. Open **开发文档** (Developer docs) on the
same page for details.
[Plugin development](docs/plugin-api.md)

Schedule recurring work on the desktop and deliver summaries to configured
channels such as WeChat, Feishu/Lark, WeCom, DingTalk, Slack, Telegram, and QQ.
Supported chat channels can also submit and follow tasks after you configure
the agent, project, and authorized senders. The desktop must be running;
execution and notification outcomes are tracked separately.
Use queues to organize tasks on the board and set when manual confirmation
is required. A delivered task stays in review until you accept it.
[Notifications](docs/notifications.md) · [Task inbox](docs/task-inbox.md)

## Local first

Conversations, roles, indexes, and configuration are stored locally. Files stay
in project or session directories. In **Settings → 存储空间**, inspect
local disk usage, find the associated conversations and tasks, and clean up
expired logs and rebuildable caches. Core desktop use, mobile connections, and
the public plugin catalog require no Lumo account. Agent authentication and
model costs follow your provider. External services receive the context you
send to them. Scheduled tasks send result summaries and file names to the
notification channels you select. Channel credentials are stored separately on
your computer. [Data storage](docs/data-storage.md)

## Documentation and license

[User guide](docs/user-guide.md) · [Local development](docs/local-development.md) ·
[Self-hosting](docs/self-hosting.md) · [Architecture](docs/platform-architecture.md)

Lumo's own code is licensed under [Apache-2.0](LICENSE). Bundled third-party
components and separately licensed plugins retain their own terms.
[Third-party notices](docs/third-party/)

## Build and contribute

Share a use case, report an installation issue, improve documentation, create
a plugin, or contribute code and tests. Start a GitHub issue to discuss an idea,
or follow the [contribution guide](CONTRIBUTING.md) to submit a pull request.
The desktop feedback form also accepts diagnostic logs and screenshots.

**Contact the author on WeChat: `bangtz`. Include `lumo` in your friend request.**
