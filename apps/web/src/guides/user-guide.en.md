# Lumo user guide

Work with AI assistants on documents, tasks, and deliverables in one place. Start on your computer and add roles, plugins, or a phone as you need them. Project files stay on the computer doing the work. Models and external tools receive the information they need for the task.

<!-- chapter: install -->
## Install and connect agents
<!-- keywords: download setup onboarding first launch installer sign in macOS Windows Linux API key -->

Install the desktop app and connect an agent so you can send a message from the workbench. An agent is an AI assistant that reads documents, uses tools, and carries out work for you.

### Download and install <!-- download -->

1. Open the [download page](https://lumo.org.cn/download) and choose the installer for your computer. Check **About This Mac** for your chip or **Settings → System → About** for your Windows system type. Check the version and any **Preview** label under the download button; for other releases, you can also download a stable installer from [GitHub Releases](https://github.com/bubugx/lumo/releases/latest).
2. On macOS, drag Lumo into **Applications** and open it. On Windows, run the `.exe` installer and follow the setup wizard. It installs for the current user into `%LOCALAPPDATA%\Lumo` by default (changeable in the wizard, no administrator rights required). On the finish page, **Run Lumo** and **Create desktop shortcut** are selected by default, so clicking **Finish** launches Lumo immediately; you can also open it later from the Start menu or desktop shortcut. Windows installers are currently unsigned; if SmartScreen appears, verify the download source and choose **More info → Run anyway**. On Linux, choose the package offered for your system.
3. Desktop first launch currently opens the main workbench directly and detects available local agents next to the composer at the bottom, where you can switch the agent, account, and model. It does not open the setup guide automatically. To open the connection wizard (with **Install and connect**, **I have an API key**, and **A2A Agent**), open **Settings → General** (menu **Lumo → Settings…** or the gear icon at the bottom left), scroll down to **Get started with Lumo** at the bottom, and click **Start setup**.

![The agent connection guide, opened from Settings → General → Start setup](../../public/captures/first-start-en-light.webp)

*Select an agent, confirm the account and model below, and click **Open workspace**; to look around first, choose **Skip for now** at the top right.*

### Choose a connection <!-- connect -->

- **Use an existing agent account.** Keep your existing login or follow the sign-in prompts for an agent such as Codex or Claude Code.
- **Use an API key.** Select **I have an API key** and follow the setup prompts for your provider's address, model, and key.
- **Connect a hosted assistant.** If you received a service address or an Agent Card, see [Connect an A2A agent](https://lumo.org.cn/docs/guide/a2a).
- **Bring over work from another agent.** Open **Import from another agent** to preview and choose sessions, skills, rules, or tool settings to copy into Lumo.

**Verify the connection.** Send a short message from the workbench. Once you receive a reply, [try your first task](https://lumo.org.cn/docs/guide/first-task). If you cannot send a message, see [Agent or model issues](https://lumo.org.cn/docs/guide/troubleshooting#agent).

### Desktop agents and standalone CLIs <!-- desktop-agents -->

Check which native client the connection uses before selecting a model or adding tools. Kimi Code and Kimi Chat, and Pi Roam and Pi (ACP), each use separate entry points and account settings.

| Connection | What you need | MCP and resources |
| --- | --- | --- |
| Cline | Prefer `cline --acp`. On macOS, Lumo can also use the CLI bundled with Cline Desktop. Set up your provider in Cline. | Supports stdio, Streamable HTTP, and SSE. Lumo merges session settings with Cline's MCP settings and leaves the original file intact. |
| Hermes Agent | Prefer `hermes acp`. On macOS, a compatible Hermes Desktop bundle can supply the agent without a separate Python installation. | Resource support follows the client's ACP capabilities. Verified MCP transports depend on the client version. |
| Kimi Chat | On macOS, install the full Kimi Chat app, sign in there, and open its local agent before rescanning and refreshing models in Lumo. | Supports text, skills, and native tools. Use Kimi Code for custom MCP servers. |
| Kimi Code | Sign in to the official Kimi Code CLI and use `kimi acp`. Lumo can detect an existing `~/.kimi-code/bin/kimi` installation. | Supports stdio, Streamable HTTP, SSE, and skills through its own ACP entry point. |
| Pi Roam | Open the official desktop app, configure a model, and keep the default local service running. The official `pi-roam` CLI also works. | Supports stdio, Streamable HTTP, and SSE for the private session. Lumo prompts for approval on each call to an MCP server it adds. |
| Pi (ACP) | Use the `pi-acp` adapter with the official npm Pi CLI and Node.js. | The default compatible entry point uses a private extension to register session MCP. Custom arguments and separate account instances retain their existing behavior. |

Lumo checks the standard macOS Applications folders for compatible Cline and Hermes runtimes. It also checks candidate Cline paths on Windows and Linux, where the desktop packages still need platform-specific verification. For a custom install location, configure the full path and protocol arguments for the compatible agent executable. Existing custom commands, arguments, and accounts remain available.

Cline's model picker shows the provider for each model. Lumo passes that provider's credentials to the agent process. After editing providers in Cline, rescan and refresh the model list, then select a provider-qualified model for older chats. See the [Cline guide](https://github.com/bubugx/lumo/blob/main/docs/agents/cline.md).

After upgrading, threads from the old default Kimi CLI connection move to Kimi Code with their original thread and account settings. The Headless Host can resume those threads directly. See the [Kimi upgrade guide](https://github.com/bubugx/lumo/blob/main/docs/agents/kimi.md) for custom configurations and conflicts.

Pi Roam manages its native tools. Lumo handles approval for the MCP servers it adds and cleans up its session servers when the connection closes. See the [Pi Roam guide](https://github.com/bubugx/lumo/blob/main/docs/agents/pi-roam.md) and [Pi (ACP) guide](https://github.com/bubugx/lumo/blob/main/docs/agents/pi-acp.md) for supported versions and verification results.

After detection, sign in to the relevant client and send a short message. If you use MCP, verify that the tool actually ran. Setup and Settings list detected agents that need a connection component and explain how to add it. Lumo waits for that component before starting tasks or loading models. **Conversation verified** reflects an earlier successful reply from the default native account. Current sign-in or availability errors take precedence. A successful rescan clears the in-memory and saved model lists so a refresh can retrieve the latest models. If the rescan fails, the previous list stays available.

### Change language and appearance <!-- appearance -->

Open **Settings → General** on the desktop (menu **Lumo → Settings…** or the gear icon at the bottom left). Under **Display language**, choose English, Simplified Chinese, or Follow system. Under **Appearance**, choose Light, Dark, Follow system, or Customize. Existing messages stay in their original language.

![Display language and appearance in General settings](../../public/captures/settings-en-light.webp)

<!-- chapter: first-task -->
## Complete your first task
<!-- keywords: tutorial example sample first prompt new chat approvals review Markdown checklist -->

By the end, you will have a checklist you can open and know where to find progress, approvals, and files. Before you begin, [connect an agent](https://lumo.org.cn/docs/guide/install#connect).

### Send the first message <!-- send -->

1. Choose **Try the example** in the workbench or start a new chat and write your own request. The example uses its own folder.
2. Check the agent and model near the message box. Start with **Request approval** so you can check the tool, file path, and scope before authorizing an operation.
3. Send a request such as “Turn these three event notes into a Markdown checklist. Group the items into before, during, and after the event. Save it as event-checklist.md.”

### Review the result <!-- review -->

> **From request to result**
>
> 1. **Describe the task**\
>    Give the goal and the file format.
> 2. **Handle requests**\
>    Answer questions or approve actions in the chat.
> 3. **Check the result**\
>    Open the file and check its contents and location.

![A completed team conversation in the Lumo workbench](../../public/captures/workbench-en-light.webp)

*Open a result from the chat to inspect the actual file in the workbench.*

Check the content and where the file was saved. Ask for changes in the same chat. The example offers **Open output** and **Open containing folder** when it finishes. Starting a task uses your provider's allowance.

<!-- chapter: headless -->
## Headless Host and CLI
<!-- keywords: Linux install Headless Host CLI terminal systemd Ubuntu Debian Fedora AppImage model remote pairing -->

Lumo runs one instance for each data directory. Open its desktop window or keep it running in the background on a server. The same instance owns projects, conversations, queues, agents, and model settings. Paired phones and computers use their usual controls.

### Install the CLI <!-- install-cli -->

Desktop stable releases starting with `0.4.1` include the Headless CLI. Run `lumo --version` and `lumo --help` to check your version and find `host` and `connect`. [Download the stable release](https://lumo.org.cn/download)

- **macOS** Install Lumo in Applications and open it once to register `~/.local/bin/lumo`. Reopen your terminal and use `type -a lumo` to check which entry comes first on PATH. You can also run `/Applications/Lumo.app/Contents/MacOS/lumo` directly.
- **Windows** The installer registers `lumo` for your Windows user account. Open a new PowerShell or Command Prompt from the Start menu (already-open terminals do not pick up the updated PATH) and run `where.exe lumo` to check the command path. You can also run `cli\lumo.exe` from the Lumo installation directory (by default `%LOCALAPPDATA%\Lumo\cli\lumo.exe`).
- **Linux** Run `uname -m` to identify the architecture. Select x86-64 for `x86_64` or ARM64 for `aarch64`. AppImages from Lumo 0.4.4 use Ubuntu 22.04 as the baseline for graphical desktops. For a machine without a desktop, install Lumo Server on Ubuntu 24.04 or a compatible system with glibc 2.39 or later. [Download Lumo for Linux](https://lumo.org.cn/download?platform=linux-x64)

In a Linux desktop session, replace `FILE.AppImage` with the downloaded filename. Running it without arguments opens the desktop window. Use the AppImage path in place of `lumo` in the terminal examples in this chapter.

```sh
chmod +x ./FILE.AppImage
./FILE.AppImage
# Connect to the desktop instance from a second terminal
./FILE.AppImage --help
./FILE.AppImage connect
./FILE.AppImage host status --json
```

If FUSE is unavailable, run `APPIMAGE_EXTRACT_AND_RUN=1 ./FILE.AppImage`. The same prefix works for CLI subcommands.

To put the portable desktop CLI on your PATH, install the AppImage under the name `lumo`. If you also installed the standalone Server, use `command -v lumo` to check which entry point the shell uses.

```sh
install -D -m 755 ./FILE.AppImage ~/.local/bin/lumo
export PATH="$HOME/.local/bin:$PATH"
lumo --help
```

On Ubuntu 24.04 or a compatible system, install the standalone Server DEB with `apt`. It includes a systemd user service. Use the actual downloaded filename in these examples.

```sh
sudo apt install ./lumo-server_VERSION_ARCH.deb
lumo host start
lumo host status --json
```

If you downloaded the `tar.gz` archive, replace the example filename with the one you downloaded.

```sh
tar -xzf lumo-server_VERSION_ARCH.tar.gz
install -D -m 755 lumo ~/.local/bin/lumo
export PATH="$HOME/.local/bin:$PATH"
lumo --version
```

### Start the Host and run a task <!-- commands -->

`0.4.0-beta` uses `lumo connect` to check the connection and `lumo chat --project .` to open a conversation. The no-argument session, `connect --session`, and `connect --status` below are available starting with `0.4.1-beta`.

`lumo` opens an interactive session in the current directory and starts the background Host if needed. `lumo connect` opens a session on the running local Host. Inside the session, type `/help` for commands, `/sessions` to find a saved conversation, or `/exit` to return to your shell. The Host keeps running. Use `lumo host start` to start the background service on its own. You can also reach a Linux standalone Server from a paired device.

```sh
lumo host start
lumo connect                # Open a session and type /exit to return
lumo connect --status       # Check the connection and exit
lumo host status --json     # Read the PID and window state
lumo run --help
lumo run --project /srv/repos/app --agent codex --json "Summarize the project README"
lumo host stop
```

![Recorded terminal output for starting, checking, and stopping Headless Host](../../../../docs/assets/user-guide/headless-cli.png)

`host status --json` and `connect --json` report the version, process ID, workbench readiness, and window visibility. Use `lumo serve` to keep the process in the current terminal. If an instance is running, the command shows its status. `run` registers the local project directory if necessary. It normally waits until the task reaches an outcome such as completed, failed, or awaiting approval, then returns the task record. Read `status` and `result` to determine the outcome. With `--follow false --json`, the submission immediately returns a receipt with `sessionId` and `runId`.

Install or configure an Agent on the execution machine. On a standalone Server, run `lumo host agent discover` to find Codex and Claude Code on the execution user's PATH. The CLI's `--agent` selects the executor. If omitted, the CLI uses the first Agent returned by the Host. It uses the executor's configured model by default. Pass `--model` to select a native model by ID or `--profile` to select a saved custom model. Run `lumo host catalog` to list project, Agent, and profile IDs.

Run `lumo host composer --workspace PROJECT_ID --agent AGENT_ID` to list project commands and references. Submit `/command arguments` to run a project command, repeat `--resource` to reference saved rules, skills, knowledge, or MCP configurations, or pass `--role` to use a saved role with its own executor and model.

The Host rescans project and shared resources, retaining saved enablement settings. Use `--resource file:README.md` to reference a project file or `--resource directory:docs` to reference a directory. On a phone, type `@` to select references. Files are copied into conversation storage using the desktop attachment preparation process. Use the existing reference and attachment buttons on the phone.

### Multi-turn terminal conversations and recurring tasks <!-- conversations -->

```sh
lumo chat --project /srv/repos/app --agent codex
lumo host sessions --json
lumo host tasks --json
lumo chat --session SESSION_ID
lumo run --session SESSION_ID --model MODEL_ID "Continue verification"
lumo host history SESSION_ID
```

`chat` is an interactive line-oriented terminal conversation. Enter `/help` for commands, `/new` for a new conversation, `/open SESSION_ID` to restore a conversation, `/model` to list models, `/model MODEL_ID` to select a native model, `/model default` to reset it, and `/profile PROFILE_ID` to select a custom model. Use `/account` and `/effort` to change account and reasoning depth. Use `/refs` to list references and commands, then add a reference to the next message with `/use REFERENCE_ID`. When an approval is pending, use `/status` to find its ID and `/approve APPROVAL_ID yes` or `no` to respond.

`/goal OBJECTIVE` starts a persistent single-Agent goal. `/loop 5m TASK` schedules repeated execution (10 seconds to 24 hours) and returns a receipt immediately. Inspect the run using `lumo host task-status RUN_ID`, pause with `lumo host cancel TASK_ID`, resume with `lumo host resume TASK_ID`, and end with `lumo host end TASK_ID`. In chat, use `/cancel`, `/resume`, and `/end`.

### Assistant and role collaboration <!-- execution-modes -->

```sh
lumo run --project /srv/repos/app --mode assistant "Organize tasks and delegate the project work"
lumo run --project /srv/repos/app --mode team "Coordinate implementation and independent review"
lumo host work SESSION_ID
lumo host guide TASK_ID "Add acceptance requirements"
```

Assistant delegation and team execution use the saved agents, models, and roles on the desktop Host or the standalone Server. On a phone, use the **Assistant** tab or choose **Single Agent** or **Team** from the conversation mode menu. Use the same conversation to change models, review delegated work and team stages, or respond to approvals. Local CLI tasks also support approval from the terminal.

After pairing, select the Server in **Schedules** on desktop or open **Tasks → Schedules** on your phone. Plans use the Server's local time zone and continue to run after the clients close. Open the plan to see its results, or send follow-up proposals to the Task Inbox.

### Keep the Host running on Linux <!-- systemd -->

After installing the Lumo Server DEB, run the commands as the user who owns the projects and agent settings. Use `systemctl --user stop lumo-headless-host.service` to stop the service.

```sh
systemctl --user daemon-reload
systemctl --user enable --now lumo-headless-host.service
lumo host status --json
journalctl --user -u lumo-headless-host.service -f
```

To start at boot and continue running after SSH logout, have an administrator run `sudo loginctl enable-linger USER` for that account.

### Connect a client to the background Host <!-- remote -->

On a standalone Server, run `lumo host pair create --kind desktop --server https://your-lumo-service.example` and paste the code into **Add Computer**. For a phone, create the invitation with `--kind mobile --json` and open the returned `link` or scan a QR code containing that link. After the client opens the invitation, run `lumo host pair approve INVITATION_ID` on the Server.

For the desktop edition, open **Settings → Devices & collaboration** on the executing computer and enable **Allow remote collaboration**. On a phone, scan the QR code under **Mobile connection**. On another computer, use **Computer pairing** on the target to copy the pairing string, then **Add Computer** on the controlling computer to paste it. Confirm the initial pairing on the executing computer.

After pairing, keep Lumo running on the executing computer. Clients connect through the configured relay and use the usual project picker, conversation, approvals, and results. Hiding the window keeps remote conversations available. Physical desktop control depends on the computer's graphical session and its screen-control authorization.

- [Pair a phone with a computer](https://lumo.org.cn/docs/guide/mobile)
- [Work across computers](https://lumo.org.cn/docs/guide/multi-computer)

<!-- chapter: workbench -->
## Projects, chats, and files
<!-- keywords: workbench workspace folder attachments file viewer Office Word Excel PPT PDF terminal browser memory storage disk rollback undo -->

A project keeps related chats, tasks, and materials together. For example, create a project for monthly events and link the folders that contain your event materials.

### Organize a project <!-- projects -->

1. Add a project from the sidebar. Name it and use **Add folder** as needed. You can also drop files or folders into the folder area.
2. When starting a chat, choose the project and its working folder. A project without a linked folder uses a folder managed by Lumo.
3. Right-click the project and choose **Edit project** to rename it or change linked folders. Removing a link keeps the files on your computer.

*Link several folders to one project and choose the working folder when you start a chat.*

### Follow progress and inspect files <!-- files -->

- **Add instructions mid-task.** Messages can queue while an ordinary task is running. Edit, delete, or send them early above the composer.
- **Inspect the work.** The right-hand workbench shows files, changes, terminals, websites, and plugins. Select a file to see its preview.
- **Restore an earlier point.** If the chat supports checkpoints, review the restore scope before restoring files and agent context together. Combined restore is available on macOS, Linux and Windows. On Windows, use a Git workspace on a local fixed NTFS volume. Tasks recorded before Windows activity tracking was enabled cannot be restored. Close terminals, older clients and other programs writing to that workspace before checking restore eligibility.

### Work with office files or desktop apps <!-- office -->

Ask for an editable Word document or an Excel workbook with formulas, then open the actual file to check it. The workbench also previews PowerPoint, PDF, Markdown, images, and media. Excel previews show saved formula results.

On macOS, agents with access to computer application tools can inspect open apps, click controls, type, and take screenshots. On first use, grant Lumo Accessibility and Screen Recording in **Privacy & Security**, then approve operations in the chat as needed.

### Review conversation memory and storage <!-- memory -->

Open **Settings → Agents & teams → Conversation Memory** to review saved preferences and project instructions. Follow a memory back to its chat, pin it, deactivate it, or delete it. Control automatic collection and agent recall separately. Under **Storage**, see where files and sessions are kept before confirming cleanup. See [data storage](https://github.com/bubugx/lumo/blob/main/docs/data-storage.md) for details.

<!-- chapter: tasks -->
## Manage and review tasks
<!-- keywords: task center inbox kanban board queue backlog dispatch approval rework dependency status acceptance -->

Use **Tasks** for work that needs its own status, an assignee, a delivery record, or a dependency on another task.

To hand work to another team member, see [Team task management and assignment (Beta)](https://lumo.org.cn/docs/guide/team-tasks).

### Create and assign a task <!-- create -->

1. Open **Tasks** from the sidebar and choose **New task**. You can also register work from a chat through its action menu.
2. Enter a title, project, deliverable, and acceptance criteria. For example, “Add a dietary preferences field to the event registration form and deliver the updated spreadsheet.”
3. Pick a queue and add dependencies, an agent, or a role as needed. Start the task. Its details link to the chat where you can answer questions and handle approvals.

![Status columns in a new task board](../../public/captures/task-board-en-light.webp)

*Open a card to inspect its activity and deliverables.*

### Review and accept the work <!-- accept -->

> **The task lifecycle**
>
> 1. **Register the task**\
>    Choose a project and write the acceptance criteria.
> 2. **Start work**\
>    Choose how the task runs and follow its status.
> 3. **Review delivery**\
>    Open the files or links and check each requirement.
> 4. **Decide what’s next**\
>    Accept the delivery or ask for specific changes.

When a task is awaiting review, open its details and check the actual files, records, or links against your criteria. Accept the work or ask for specific changes. You can create queues for different kinds of work and set which stages require human review. If the computer closes unexpectedly, inspect any existing results before resuming an interrupted task.

See the [task inbox and scheduling reference](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md) for additional settings.

<!-- chapter: butler -->
## Use Lumo Assistant
<!-- keywords: lumo assistant arranged work delegate assignment status followup follow-up project coordinator -->

Lumo Assistant can answer questions or check progress. It can also arrange work for a project's agents or roles and report back on the results.

### Delegate with the Assistant <!-- delegate -->

1. Open **Lumo Assistant** from the sidebar. In a regular single-agent chat, type `@lumo` and select the Assistant to use the current project.
2. Give the project, goal, and acceptance criteria. For example, “Fix the checkout view in the Store Redesign project and verify it at 390 pixels wide.”
3. Confirm the assignment if prompted. Open **Assistant activity** in the upper right to jump into the task or chat, approve actions, add instructions, or review the delivery.

[![The Lumo Assistant welcome screen with starter prompts and the task composer](../../public/captures/butler-en-light.webp)](../../public/captures/butler-en-light.webp)

*Select a starter prompt to draft a request, then edit it to suit your task.*

After enabling team collaboration and joining a team, you can also [assign a task to a teammate or check its progress](https://lumo.org.cn/docs/guide/team-tasks#assistant) through Lumo Assistant.

### Continue earlier work <!-- continue -->

Name the original task and give the new instruction. For example, “Continue the checkout fix and check the coupon field.” After matching it, the Assistant sends the instructions back to the original task or chat. Use **Settings → Lumo Assistant** to manage the agent, account, model, permissions, confirmation, and eligible roles.

<!-- chapter: sharing -->
## Share a conversation
<!-- keywords: chat share public link conversation snapshot publish expiration expiry revoke remove sharing history -->

Publish selected messages to a link. Use it to share a decision, a list of steps, or part of a discussion.

### Select, preview, and publish <!-- publish -->

> **From messages to a share link**
>
> 1. **Select messages**\
>    Choose the parts you want to share.
> 2. **Check the original**\
>    Review text and links. Mask details as needed.
> 3. **Set an expiry**\
>    Enter a title and choose when the link expires.
> 4. **Publish and copy**\
>    Publish the selection and copy the web link.

1. Choose **Share chat** from the top of a chat, select the messages, and choose **Preview Sharing**.
2. Edit the title and expiry. Choose **Source** to review the text, Markdown and link addresses. Choose **Preview** to check the formatting.
3. Choose **Publish share** and copy the link. Anyone with the link can open it until it expires.

![Desktop share preview showing the title, expiry and selected messages](../../public/captures/share-preview-en-light.webp)

*Review the title and selected messages and set the expiry before publishing.*

> Sharing publishes the text of the selected messages at that moment. To hide private details, select and mask the text in preview or deselect its message.

### Change expiry or remove a share <!-- manage -->

Open **Settings → Conversation Share Management** to copy a link, change when it expires, or delete it. Deleting makes the old link unavailable. To manage a share created on a paired remote device, choose that device in the management view.

<!-- chapter: automation -->
## Schedules and workflows
<!-- keywords: automation timer recurring cron interval goal loop notifications workflow webhook MCP HTTP Feishu WeChat email -->

Schedule recurring jobs such as weekly checks or daily document updates. Use workflows to arrange jobs with several steps.

### Schedule a recurring job <!-- schedules -->

1. Open **Schedules** and add a schedule. Select the project, working folder, agent or role, and describe the work.
2. Set the time or frequency and review execution permissions. Try running it once to check the files and approval behavior.
3. Review each run's status, response, files, and approval requests in the run history. See the [notification guide](https://github.com/bubugx/lumo/blob/main/docs/notifications.md) to set up a delivery channel.

Schedules run on the computer hosting the work, so keep it online with Lumo running. In a chat, use `/goal` to keep working toward an objective and `/loop` to repeat work at an interval.

### Connect steps or start work from other tools <!-- workflows -->

Use the workflow plugin to arrange steps, approvals, and results. To let a script or service submit tasks, open **Tasks → Integration and testing → External MCP / HTTP**, set up the caller, and choose what it can do in each project. See the [external integration steps](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md#%E5%A4%96%E9%83%A8-mcp--http-%E5%A6%82%E4%BD%95%E6%8E%A5%E5%85%A5).

<!-- chapter: roles -->
## Create and configure roles
<!-- keywords: role catalog directory settings role instructions persona work distribution reviewer editor -->

A role is a reusable description of who does what. Set up an editor to draft copy, for example, and a reviewer to check facts, sources, and gaps. Each role can use its own agent, model, and tools.

### Define responsibilities and tools <!-- configure -->

1. Open **Settings → Agents & teams → Team roles**, or open the **Role directory** near the chat composer.
2. Start with a built-in role or add your own. Give it a name, responsibilities, and deliverables. For example, “Check how this spreadsheet counts customers and list any numbers you could not verify.”
3. Choose the agent, account, and model. Select the skills, materials, or computers the role can use, then save.

![Team roles in Settings](../../public/captures/roles-en-light.webp)

*Open a role to set its responsibilities and how it runs.*

### Assign work to a role <!-- assign -->

In a chat, type `@` and choose a role, or switch to [role mode](https://lumo.org.cn/docs/guide/collaboration) to let a coordinator assign work. Browse the [role catalog reference](https://github.com/bubugx/lumo/blob/main/docs/role-catalog.md) for built-in roles.

<!-- chapter: collaboration -->
## Role mode and automatic collaboration
<!-- keywords: team execution console multiple agents multi-agent parallel handoffs review roles coordinator shared work -->

Use role mode when several responsibilities are involved. A coordinator can divide the job, assign the right roles, manage handoffs, and summarize the delivery.

To invite colleagues and assign work to them directly, use [Team task management and assignment (Beta)](https://lumo.org.cn/docs/guide/team-tasks).

### Start from a goal <!-- launch -->

1. Make sure the [role directory](https://lumo.org.cn/docs/guide/roles) has roles with working agent connections.
2. Switch the chat to **Role mode**, or use `@team` in a single-agent chat to start collaborating.
3. Send the goal, materials, and acceptance criteria. For example, “Draft a project plan from these notes. Have another role check the dates and owners for omissions.”

### Assign roles automatically or by name <!-- assign -->

The coordinator picks roles from those available for automatic assignment. To assign work to a specific role, type `@`, select the role, and describe what it should do. Work that depends on other steps or touches the same files waits, while independent steps can run in parallel.

> **How roles work together**
>
> 1. **Set the goal**\
>    Name the materials, deliverables, and acceptance criteria.
> 2. **Assign roles**\
>    The coordinator divides the work and orders the steps.
> 3. **Hand over work**\
>    Open shared files in the team console.
> 4. **Review delivery**\
>    Check the actual output against your criteria.

### Track task progress <!-- progress -->

Select **View Collaboration** beside the progress indicator in the chat to open the Team console. Use **Role activity** to see who is involved, what each role is working on, and why a task is waiting.

### Inspect handoffs and reviews <!-- handoff -->

In the Team console, open **Shared handoffs** to view notes, deliverables, and review records. A separate role can review the work and request changes. Give updated instructions in the original chat.

![Shared handoff notes and deliveries in the team console](../../public/captures/handoffs-en-light.webp)

*Shared handoffs shows what each role passed along and the files it produced.*

<!-- chapter: team-tasks -->
## Team task management and assignment (Beta)
<!-- keywords: team collaboration team management invitation code member inbox task board assignment subtask delivery review changes assistant -->

Assign work to a teammate, track acceptance and execution, and have a designated reviewer check the delivery. This desktop feature is in Beta and is off by default. You can manage personal tasks directly in **Tasks**. Turning team collaboration off pauses syncing and keeps existing team records.

The screenshots show the Chinese desktop interface with example tasks. The steps use the English labels.

### Enable team collaboration and invite members <!-- enable -->

1. In the desktop app, go to **Settings → General → Collaboration** and turn on **Team collaboration**. **Team management** appears in the sidebar.
2. Create a team in **Team management**. Owners and admins can open **Members**, choose **Invite member**, and share the invitation code.
3. The invitee also turns on team collaboration, selects **Join team** in **Team management**, and enters the code. For joining and syncing, keep the computer that created the team online with Lumo running.

![The Collaboration section in General settings showing the Team collaboration Beta toggle switched off](../../../../docs/assets/user-guide/team-task-settings.webp)

*In **General** settings, find **Collaboration** and turn on the switch on the right.*

### Create a team task or assign an existing one <!-- assign -->

**Create a team task.** Go to **Team management → Open task board → New team task**, or choose **Team task** in **Tasks → New task**. Enter the task name, goal, scope, and acceptance criteria. Choose an assignee and an optional group.

![The New task dialog with Team task selected and fields for the name, instructions, assignee, and group](../../../../docs/assets/user-guide/team-task-create.webp)

*Choose an assignee, then select **Create and assign**.*

**Assign an existing personal task.** Open the task and choose **Assign to a team**. Expand **Shared content** to check the task name and instructions, then select the assignee. If a run is in progress, wait for it to finish before assigning the task to another member.

![The Assign task dialog with Shared content, Assignee, Group, and Confirm assignment controls](../../../../docs/assets/user-guide/team-task-assign.webp)

*Choose the teammate from **Assignee**, then select **Confirm assignment**.*

Assignments to teammates show as **Awaiting acceptance**. The assigner can reassign the task before it is accepted. In **Team management**, filter by group or use the tree view to follow parent tasks and subtasks.

### Accept, run, and review an assignment <!-- delivery -->

**Accept the assignment.** Open the **Awaiting acceptance** card in **Tasks → Needs my attention**. Check who assigned it and what it requires, then select **Accept assignment**. You can also select **Return task** and give a reason.

![An incoming team task awaiting acceptance, with its requirements and the Accept assignment and Return task buttons](../../../../docs/assets/user-guide/team-task-accept.webp)

**Start work.** When you accept the team task, it moves to **Ready**. If you are in the collaboration details, select **Go to execution**. To run the task with an agent, check the local project, agent, model, and permissions on the assignee’s computer, then start the run.

![An accepted task ready to run, with the project, agent, model, and Confirm and Execute button visible](../../../../docs/assets/user-guide/team-task-execute.webp)

*Check the execution settings on your computer, then use the button in the lower-right corner to start the run.*

**Submit the delivery.** Post progress or discuss open questions in the task details, then add a delivery summary and any shared links. Resolve blocking discussions and complete subtask reviews before submitting.

**Review the delivery.** The designated reviewer checks the current version under **Deliveries and reviews** and selects **Review delivery**. Choose **Accept delivery**, or enter feedback and select **Request changes**. The task retains each delivery version and its review feedback.

![The Review delivery dialog showing the delivery version, summary, feedback field, and actions to request changes or accept](../../../../docs/assets/user-guide/team-task-review.webp)

### Assign or track work with Lumo Assistant <!-- assistant -->

Tell **Lumo Assistant** the team, teammate, goal, and acceptance criteria. For example, “Assign the Help Center review to Lin on the Documentation team. Check every download link and deliver a list of problems.” You can also ask for acceptance and delivery status by task name. A successful assignment waits for the teammate to accept it. Follow the task record for execution progress.

### Check what is shared <!-- privacy -->

Teammates can see a task summary, including its title and stage. Instructions, discussions, detailed progress, and delivery records are visible to its named participants. Task notes and delivery evidence stay private to the source computer by default. Under **Device context access**, the assignee can grant a named participant access to an individual record and revoke that grant.

<!-- chapter: mobile -->
## Connect a phone or tablet
<!-- keywords: mobile app Android iPhone iPad QR scan pairing PWA APK mobile browser connection offline device -->

Pair a phone or tablet to open desktop chats, give instructions, handle approvals, and view results. The paired computer runs the work.

### Pair for the first time <!-- pair -->

1. Keep Lumo running on the computer. Open **Settings → Devices & collaboration → Mobile connection** and choose **Generate pairing QR code**.
2. Install the Android preview or open the [mobile web app](https://lumo.org.cn/mobile/) on an iPhone or iPad. Open **Devices → Scan to connect** on the mobile device and scan the desktop code.
3. Check the device on the desktop and approve the connection. To use its chats, projects, and tasks, turn on **Allow remote collaboration** there.

![Mobile connection settings with the Generate pairing QR code button](../../public/captures/device-pairing-en-light.webp)

*Pairing invitations expire after five minutes. Generate a new one when needed and use it with your trusted devices.*

### Follow up from your phone <!-- follow-up -->

Open **Assistant** at the bottom or go to the relevant chat. Add a message, send an attachment, or respond to a question or approval request. Use **Scheduled work** to open an existing task. If the computer appears offline, check that it is awake, connected, and running Lumo. The app syncs the latest state after reconnecting. If you cannot connect, see [Pairing and offline devices](https://lumo.org.cn/docs/guide/troubleshooting#device).

![A mobile chat showing the data analyst’s sales totals and team progress](../../public/captures/mobile-en-light.webp)

*Read the sales totals in the original chat. Tap **Team** above the message box to check each task’s progress.*

<!-- chapter: remote-work -->
## Work with remote tasks and chats
<!-- keywords: remote control remote connection remote approval remote session offline reconnect access workbench approve run -->

Use a paired phone or another computer to open the Lumo workbench on the computer running a task. Check its status, add instructions, and approve actions while away from your desk.

### Open a remote workbench <!-- enable -->

1. Complete [phone pairing](https://lumo.org.cn/docs/guide/mobile#pair) or [computer pairing](https://lumo.org.cn/docs/guide/multi-computer#pair).
2. On the computer running the work, open the device settings and turn on **Allow remote collaboration**. This option starts off disabled.
3. On the device you are using, select the target computer. Open its chats, tasks, or projects to see the status and follow up in the original chat.

*Check the active computer before sending instructions or approving an action.*

### Reconnect or remove access <!-- disconnect -->

The target computer must be online and running Lumo. To resume a temporary connection, select **Reconnect** on the device that disconnected. To withdraw access, select **Permanently unpair**. Removing a device from the controller clears its local entry. To share a screen and control the mouse or keyboard, see [Control a computer desktop](https://lumo.org.cn/docs/guide/remote-desktop).

<!-- chapter: multi-computer -->
## Pair computers and coordinate their work
<!-- keywords: multi computer multiple computers multi-device batch dispatch pairing code summary simultaneous device collaboration -->

Divide work by computer. For example, have a Windows computer check an installer and a Mac prepare release notes, then summarize both results in one place.

### Pair another computer <!-- pair -->

1. On the computer that will run the work, open **Computer connections and collaboration → Computer pairing**, then generate and copy a pairing code.
2. On the other computer, open the same page, choose **Add computer**, and paste the code. Check and approve the request on the target computer.
3. To access its projects and tasks, enable **Allow remote collaboration** on the target computer. Name each device so you can tell them apart.

### Dispatch work and summarize results <!-- dispatch -->

> **Dispatch work across computers**
>
> 1. **Choose computers**\
>    Pick online devices that allow remote collaboration.
> 2. **Assign work**\
>    Choose a project and an agent for each computer.
> 3. **Follow progress**\
>    Handle approvals in the originating chats.
> 4. **Collect results**\
>    Summarize the successful outputs when the tasks finish.

Open **Collaboration tasks**, choose the project, executor, and task for each computer, then send the work. Open the originating device's chat to handle approvals. When the tasks finish, you can summarize the results on a computer that succeeded. Files are kept on their respective computers.

*Selecting a device opens its task settings. Review each assignment before starting the collaboration.*

If dispatch status is unclear, use **Check dispatch result** before retrying. Other computers can continue when one fails. Pairing does not wake a powered-off or sleeping computer.

<!-- chapter: remote-desktop -->
## Control a computer desktop
<!-- keywords: remote desktop remote control screen sharing screen recording accessibility mouse keyboard display Windows macOS -->

After permission is granted, use a phone or another computer to see the target screen and control its mouse and keyboard.

### Enable access and open the screen <!-- authorize -->

1. Pair the devices and turn on **Allow desktop control** for the controlling device on the target computer. This grants access to displays, mouse, and keyboard, so enable it for devices you trust.
2. The target computer must be an unlocked Mac or Windows PC that is online with Lumo running. On a Mac, grant **Screen Recording** and **Accessibility** in **System Settings → Privacy & Security**, then reopen Lumo and check its desktop permissions.
3. Find the target under **Devices** on a phone or **Added computers** on a desktop. Open **More → Control computer desktop**.

*Check the device name at the top of the screen before sending any input.*

### Use the screen and end the session <!-- operate -->

- To switch displays, choose the current display name, such as **Primary display**. On a computer, click the image to type, press Esc to release the keyboard, and use the common keys menu for key combinations. Compose text with an input method in the bottom field, then send it.
- On a phone, swipe with one finger to scroll. Leave full screen or put the app in the background to stop viewing. On a computer, pause the picture or return to the device list.
- After a brief disconnect, wait for a fresh frame before continuing. Unlock a locked computer locally. Windows secure desktops and some elevated windows limit control.

<!-- chapter: plugins -->
## Plugins and tools
<!-- keywords: extensions marketplace knowledge space Figma Design Git workflow requirements deployment MCP Skills rules integrations -->

Plugins give the workbench more tools or panels. Use Knowledge Space for notes, Design for design files, or Requirements to track requests and deliveries.

### Install and open a plugin <!-- install -->

1. On the desktop, open **Tools → Plugins**. Choose a plugin or use the available option to install a package.
2. Review its requested permissions and enable it. Open a plugin panel from the workbench. Tools exposed to agents start when called.
3. For example, open Knowledge Space, import materials or create notes, then tell the agent which materials to use. Return to Plugins to change permissions, disable, or remove a plugin.

*Keep reference material in Knowledge Space and bring relevant notes into a chat.*

### Review changes in a Git repository <!-- code -->

If the project links to a Git repository, open the Git workspace plugin, select the repository, and review file changes, history, and branches. Worktrees give separate changes their own folders. Review the selected files and target branch before committing, pushing, or opening a pull request. See the [Git workspace guide](https://github.com/bubugx/lumo/blob/main/plugins/git-workspace/README.md).

### Add skills, rules, and connected tools <!-- resources -->

- **Skills** give an agent reusable instructions for a kind of work, such as reviewing a spreadsheet.
- **Rules** record conventions for a project, such as naming and delivery requirements.
- **MCP tools** connect agents to configured and authorized external tools or services.

Manage each item from **Tools** and choose its scope. Use **Import from another agent** to reuse existing settings. Paste design service tokens into the plugin settings. Developers can use the [plugin API guide](https://github.com/bubugx/lumo/blob/main/docs/plugin-api.md).

<!-- chapter: agents -->
## Manage and switch agents
<!-- keywords: agent setup CLI installer install manager detection update remove account Codex Claude Code OpenCode Gemini Cursor Kiro Qwen Kimi ZCode -->

Keep the tools and accounts you already use, and choose the right agent for a new chat or role.

### Detect, install, or update an agent <!-- install -->

1. Open **Settings → Agents → Local agents**. Choose **Detect again** for tools you already installed.
2. To add a tool, open **Installation manager**, choose the agent and an available method, and review the installation plan.
3. After installing, sign in or choose an existing custom model. The installation manager also shows progress and lets you update or remove installations managed by Lumo.

![Local agent detection and installation options](../../public/captures/local-agents-en-light.webp)

*Check for existing tools first. Installing a tool and signing in are separate steps.*

### Pick an executor and account <!-- switch -->

Use the agent or model menu near the chat composer to select an agent, account, and model. Work that is already queued or running uses the earlier selection. Passing a chat to another agent can reuse the conversation. Resuming the original tool's session depends on the agent's support.

Codex and Claude Code support named account instances. Sign in and check account status from the agent's account controls. Usage data comes from your provider. If ZCode Desktop does not appear after detection, check the installation manager for the stand-alone CLI or official source option. For Homebrew and WinGet behavior, see [installation and updates](https://github.com/bubugx/lumo/blob/main/docs/cli-package-manager-design-2026-11-09.md).

<!-- chapter: models -->
## Configure a custom model
<!-- keywords: custom model endpoint API Key Base URL model ID provider protocol OpenAI Claude Responses Messages account quota -->

Add a model configuration to use a third-party service, a company endpoint, or your own API key with a compatible agent.

### Add and verify a model <!-- add -->

1. Open **Settings → Models** and choose **Add Model** to open the configuration form.
2. Fill in a name, the provider's base URL, its model name or ID, and the API key. Put the key in its own field and keep credentials out of the service URL.
3. Save the configuration. In a chat with a compatible agent, choose the new model from the model menu and send a short test message. You can also select it in a role's settings.

*Use the values supplied by your provider.*

### Resolve a connection issue <!-- troubleshoot -->

- **Configuration missing.** Check whether the current agent supports custom endpoints and whether the model uses a compatible protocol.
- **Authentication failed.** Check that the key is current and the provider account has access to the service and model.
- **Endpoint error.** Lumo accepts common base URLs and full endpoints ending in `/chat/completions`, `/responses`, or `/messages`. If the provider specifies a protocol, select it under **Advanced settings → Provider API**.

<!-- chapter: a2a -->
## Connect an A2A agent
<!-- keywords: A2A agent card remote agent external assistant JSON RPC HTTP bearer token endpoint Agent-to-Agent -->

Use A2A to send work to an AI assistant another person or team hosts. For example, send material to your team's specialist reviewer and read the returned result in Lumo.

### Add a remote connection <!-- connect -->

1. Go to **Settings → Agents → A2A Agent → Add A2A agent**.
2. If your provider supplied an Agent Card, load it to fill in its connection information. To enter settings yourself, specify the name, address, and protocol version. Select JSON-RPC or HTTP+JSON as required by the service.
3. Add the token or headers if the provider requires authentication. Choose **Test connection**, then save.

![The Add A2A Agent form and its connection test](../../public/captures/a2a-agent-en-light.webp)

*Read the Agent Card first if one is available, then confirm the address and authentication settings.*

### Send a request <!-- send -->

Type `@` in a regular single-agent chat, choose the configured A2A agent, and describe the work. Each message goes to the one agent you selected; the service chooses the model. If your existing chat has a running or paused ongoing task, open a new chat. Ask the service provider for the correct version and headers if the connection reports a protocol or authorization error.

<!-- chapter: recipes -->
## Walkthroughs
<!-- keywords: examples recipes use cases scenarios tutorial activity report weekly approvals -->

Use one of your own projects to finish a delivery, approve an action from your phone, or set up a recurring report.

### Ask Lumo Assistant to plan an event <!-- delegate -->

**What you'll finish.** A checklist with owners and deadlines, and a task that records the work.

1. Link the event materials folder to a [project](https://lumo.org.cn/docs/guide/workbench#projects) and check that an agent is connected.
2. Open [Lumo Assistant](https://lumo.org.cn/docs/guide/butler#delegate) and ask, “Make an event checklist from this project's meeting notes. Include an owner and a deadline on each row. Mark unconfirmed details as pending. Save it as event-plan.xlsx.”
3. Open the task from **Assistant activity**. If it requests approval, check the folder and operation before deciding whether to approve.
4. Once it is awaiting review, open the spreadsheet and check owners, dates, and pending details against the notes. Accept it or request changes in the specific rows that need them.

### Handle an approval from your phone <!-- continue-on-phone -->

**Before you begin.** Leave Lumo running on an online computer, [pair your phone](https://lumo.org.cn/docs/guide/mobile#pair), and enable **Allow remote collaboration** on the computer.

> **Pick up an approval on your phone**
>
> 1. **Open the original task**\
>    Find it in Assistant activity.
> 2. **Review the request**\
>    Check the action and what it affects.
> 3. **Check the result**\
>    Open the files from that same chat.

To see the entire app on your computer, enable **Allow desktop control** for your phone and open the [remote desktop](https://lumo.org.cn/docs/guide/remote-desktop#authorize).

### Generate a weekly report <!-- weekly-report -->

**What you'll finish.** A weekly report saved in the project and a run history you can review.

1. In [Schedules](https://lumo.org.cn/docs/guide/automation#schedules), choose a project, working folder, agent, and weekly time. Schedules follow the time zone of the computer doing the work.
2. Use repeatable instructions that identify the source and file name. For example, “Summarize confirmed updates from this week. Group them into shipped features and open items. Save a dated Markdown report.”
3. Choose **Run immediately** to try it once. Open its run record to verify the file. Keep the computer awake, online, and running Lumo at the scheduled time.

<!-- chapter: troubleshooting -->
## Troubleshooting
<!-- keywords: FAQ errors help diagnostics offline no agent no model QR code blocked approval black screen -->

Start with what you see. Check whether the agent or model cannot connect, the task is waiting for something, or the device is offline.

### Agent or model issues <!-- agent -->

- **The agent is missing.** In **Settings → Agents → Local agents**, detect tools again or open the installation manager. After installation, check that you are signed in to the intended account.
- **A message fails.** Start with a short message to check that the account and model respond. For a custom model, verify the URL, model ID, and API key, then check the agent supports that interface. See [custom models](https://lumo.org.cn/docs/guide/models#troubleshoot).
- **An A2A connection reports an error.** Use **Test connection** in Settings and ask the service provider to confirm the Agent Card, protocol version, and authentication details. See [Connect an A2A agent](https://lumo.org.cn/docs/guide/a2a#connect).

### A task is waiting or awaiting review <!-- task -->

- **Waiting for confirmation.** Open the linked chat and look for a question or an operation awaiting approval.
- **Waiting on earlier work.** Check dependencies and the queue in the task details. See whether the preceding task has delivered its output.
- **Awaiting review.** Check files against the acceptance criteria and accept the delivery or request changes. After an unexpected exit, check the recorded actions and existing files before resuming. See [Manage and review tasks](https://lumo.org.cn/docs/guide/tasks#accept).

### Pairing, offline devices, or a missing desktop picture <!-- device -->

- **The QR code expired.** Generate a new code on the computer, scan it again, and approve the pairing.
- **Paired chats will not open.** Check which computer is selected and make sure it is awake, online, running Lumo, and allowing remote collaboration. Choose **Reconnect** on the device that disconnected. See [Work with remote tasks and chats](https://lumo.org.cn/docs/guide/remote-work).
- **The chat opens but the desktop picture is missing.** Enable **Allow desktop control** for the controller and keep the target computer unlocked. On a Mac, check the Screen Recording and Accessibility permissions. See [Control a computer desktop](https://lumo.org.cn/docs/guide/remote-desktop#authorize).
