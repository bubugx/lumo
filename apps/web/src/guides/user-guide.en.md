# Lumo user guide

Lumo brings agents, conversations, projects, files, and tools into one workbench. Choose an agent yourself or ask the Lumo assistant to arrange project work, then follow up from a computer or a phone. The desktop app shows an introduction on first launch. Open **Settings → General → View onboarding** to see it again.

[![Desktop onboarding introducing projects, agents, and the Lumo assistant](assets/user-guide/first-start.webp)](assets/user-guide/first-start.webp)

## Install and connect agents

[Download Lumo](/download) for your system and processor. In the app, open **Settings → Agents → Local agents**. If you already have a CLI, select **Detect again**. To install one, open **Installation manager**, select an agent and an installation method, and review the plan before running it. The same manager shows installation output and lets you cancel, update, or remove managed installations.

[![Local agents list with detection and installation controls](assets/user-guide/local-agents.webp)](assets/user-guide/local-agents.webp)

*The list shows which CLIs are ready. The controls at the top right let you detect them again or open the installation manager.*

[![Installation manager listing agents and OpenCode installation methods](assets/user-guide/install-manager.webp)](assets/user-guide/install-manager.webp)

*For OpenCode on macOS, choose an official installation method and select **Review installation plan** to see its steps.*

**ZCode Desktop on Windows and macOS.** In **Settings → Agents → Local agents**, select **Detect again**. Lumo prefers the standalone `zcode` command. If it is absent, Lumo checks the default per-user and system-wide ZCode installations. On macOS it looks in `~/Applications/ZCode.app` and `/Applications/ZCode.app`, in that order. If you see **ZCode Desktop · Built-in agent**, return to the chat, choose ZCode and its native configuration, and send a test message. Confirm your model is available in ZCode Desktop first. A detected version identifies the launch entry. ZCode checks sign-in and model access independently.

Detect again after updating ZCode Desktop. If its bundled component is incompatible, select **Install standalone CLI** to review a plan. If ZCode lives in a custom directory and is missing from the list, search for ZCode in the installation manager, choose the official source build, and check the plan’s dependencies. For a custom CLI, use a CLI executable. Desktop shortcuts, `ZCode.exe`, and `ZCode.app` are desktop launchers. Use the standalone CLI on Linux.

Available installation methods vary by agent and system. The interface identifies missing dependencies. CLI installation and account sign-in are two steps. Follow the prompts to check sign-in after installation. Use detection to pick up a CLI you previously installed elsewhere.

A Lumo isolated installation keeps tools in separate directories and switches the active entry after verifying the update. Official standalone downloads of Kimi, Qwen, OMP, Cursor, and Kiro on macOS and Linux support this method. OMP can use a standalone binary or your existing Bun installation. Removal deletes the launch entry and preserves account configuration. The current version and versions in use by tasks, queries, or terminals are retained. Lumo cleans up previously managed versions seven days after retiring them when ownership and usage are known. Other directories are kept.

New terminals in Lumo can use its installed CLIs without a global installation. Closing the installation manager or collapsing the tools panel leaves tasks running. For supported isolated npm installations, Lumo provides private Node.js and npm runtimes when the plan requires them and uses those runtimes for that agent.

Lumo can also update and uninstall Homebrew packages it installed. It checks the prefix, version, and installation time, and preserves dependencies and account configuration. Maintain pre-existing or externally modified packages through their original tools. On Windows, WinGet can install the official Claude Code portable package for the current user. Lumo offers removal when it installed the package and its identity, version, path, and digest still match. See the agent’s official documentation to remove other installer types. The manager lists methods compatible with your system and architecture.

Before a Homebrew update, Lumo refreshes Homebrew and its sources. If the refresh fails, Lumo stops and retains the installation record. If the package’s installation state changes during refresh, review and confirm a new update plan.

On macOS and Linux, Hermes can be built from the official stable source release. It stores the official runtime and dependencies in a separate directory, so the first download may take longer and require more disk space. Updates preserve account configuration. If the upstream service rate-limits an installation plan check, wait until the indicated reset time and retry. A failed update keeps the installed version available.

### Connect a remote A2A agent

1. Open **Settings → Agents → A2A agents → Add A2A agent**. Import an Agent Card or enter a name, endpoint, and protocol version, such as 0.3.2 or 1.1. Choose JSON-RPC or HTTP+JSON.
2. Fill in the bearer token or custom request headers required by the service. Lumo sends the major and minor version (for example, 1.1 for 1.1.2) and omits the header for 0.3.x by default. If the service needs a specific value, set the `A2A-Version` custom header. Test the connection before saving.
3. Type `@` in a regular one-to-one chat and pick the configured A2A agent. Choose one agent per message. The remote service selects the model. Use a separate chat if the current one has a running or paused persistent task.

[![A2A agent dialog with Agent Card import, endpoint, protocol, and authentication](assets/user-guide/a2a-agent.webp)](assets/user-guide/a2a-agent.webp)

*When you have an Agent Card, use **Read configuration**. For manual setup, fill in the endpoint and expand **Custom headers** as needed.*

Local agents with Lumo tool access can also manage connections. Load the `a2a` module when needed, check existing connections with `a2a_list` or `a2a_get`, and use `a2a_create` or `a2a_update` with the current `revision` within the granted scope. Read requests show token state and header names. Credential values stay local and are bound to the endpoint. Manage static MCP through **Tools → MCP tools** or the `resources` module. Saved changes are usually discovered on the next run.

### Import existing configuration and conversations

Open **Import from agent** and choose **Resource configuration** or **Conversation history** for the source agent. Import history, MCP, skills, and rules independently. You can preview conversations and link them to projects before importing. Reimports are deduplicated. Use imported history as context for new work, or inspect the original records in their source tool.

### Install skills from the command line

On macOS, move Lumo to Applications and open it once. Lumo registers `~/.local/bin/lumo` and configures new zsh and bash terminals to load that directory. Reopen your terminal. Run `lumo` to list commands or `lumo skill --help` for skill subcommands and options.

```sh
lumo skill search pdf
lumo skill inspect anthropics/skills@pdf
lumo skill install --repo anthropics/skills --path skills/pdf
lumo skill install --url https://github.com/anthropics/skills/tree/main/skills/pdf
lumo skill install cli-creator --global
lumo skill install ./my-skill.zip --cwd /path/to/project
```

Short names resolve against OpenAI’s curated skill catalog. You can also pass a skills.sh page, local skill directory, `SKILL.md`, or `.skill` package. For GitHub, use `--ref` to select a branch, tag, or commit. Pass the commit from `inspect` to install the exact revision you inspected. Add `--json` to read the result and installation path in a script.

Direct installs default to `.lumo/skills` in the current directory. Use `--cwd` to target a project directory. Use `--global` or `--scope global` for `~/.lumo/skills`. Installation preserves scripts, references, and assets. Identical installations reuse the directory, and different contents with the same name are saved separately. Refresh **Tools → Skills** or ask an agent to search, inspect, or install through the `skills` module.

#### Reuse Codex and Claude Code installation commands

Replace the initial `codex` or `claude` with `lumo` for skills published through a local or GitHub plugin marketplace. Codex’s `plugin add` and Claude Code’s `plugin install` both import skills supplied by marketplace plugins.

```sh
lumo plugin marketplace add anthropics/skills
lumo plugin install document-skills@anthropic-agent-skills
lumo plugin add document-skills --marketplace anthropic-agent-skills
```

Marketplace registration and plugin installation default to user scope. Use `--scope project` or `--scope local` to use `.lumo/skill-marketplaces` and `.lumo/skills` in the project. These compatible marketplaces support plugins carrying `SKILL.md` files.

For `npx skills add` examples, replace `npx` with `lumo`. Use `--skill` to select skills, `--list` to preview, or pass a local directory or public GitHub URL. `-a lumo`, `-a codex`, and `-a claude-code` all select Lumo’s shared directory. With Codex `skill-installer` examples, use `lumo skill install` and keep the `--repo`, `--url`, `--ref`, and `--path` arguments.

```sh
lumo skills add vercel-labs/agent-skills --skill web-design-guidelines -a claude-code -y
lumo skill install --repo anthropics/skills --path skills/docx skills/pdf
```

## Conversations, queues, and persistent tasks

When creating a conversation, choose a project, agent, model, and permissions. A named project organizes conversations and tasks and can link multiple directories or none. Adding a file links its parent directory and retains the file as an entry point. For supported models, adjust reasoning effort in the model menu.

When adding a project, enter a name, add a directory, or do both. A directory-only project takes the first directory’s name. Select **Add directory** or drag files and folders into the editor. Duplicate directory links are merged. Use **Edit project** from the sidebar context menu or the conversation’s project menu to rename the project and change its directories. Any linked directory can be a working directory. Hover over a truncated path to see it in full. Renaming preserves the project ID, conversations, and tasks. Removing a link preserves files on disk. Projects without linked directories use Lumo’s project data directory for files.

[![Project editor linking the shop-web and design-notes directories](assets/user-guide/project-editor.webp)](assets/user-guide/project-editor.webp)

*Link the code and design materials to the same project. Each directory can serve as the working directory.*

Regular chats use updated directories on their next run. Running or queued tasks keep their original working scope, including revisions. New projects use stable data directories for attachments, deliverables, and memory when names and directories change. Older single-directory projects keep access to historic attachments and memory. In the file viewer, switch among linked directories and project files. Open unsaved tabs stay available. The Git workbench discovers actual Git worktrees and can switch between their change lists.

You can add messages during execution. Queue messages for ordinary tasks, then edit, remove, or send a queued message immediately as guidance from above the composer. Use `/goal` to keep advancing an objective and `/loop` to repeat work at an interval. The desktop host schedules both and keeps working when you switch pages.

Execution messages and dispatch receipts are saved. If the app exits unexpectedly, tasks with uncertain outcomes are marked interrupted and the queue is paused. Check the result before explicitly resuming to avoid repeating an operation. Tasks require a running computer. Closing the app window is different from quitting or putting the computer to sleep.

## Use the Lumo assistant

Open **Lumo assistant** from the conversation sidebar or select `@lumo` in a regular one-to-one conversation. In the dedicated assistant, state the project, objective, and acceptance criteria. When mentioned in a project conversation, the assistant can use that project.

The assistant handles quick questions and status checks directly. It can arrange a separate session when a one-off project question needs its own context. Code changes, bug fixes, and tests go into the project’s tasks and execution sessions, with the assistant following progress and summarizing results.

When following up on work, say which task to continue and include any new criteria. For example, “Continue the checkout fix and check the layout at 390 pixels.” Once the assistant matches the task, it sends the request to the original task or session and preserves the project, history, and execution role. If it is running, the new request joins its queue.

Open tasks and conversations from **Arranged work** to answer questions, respond to approval requests, and review deliverables. You can accept work in **In review** or request changes. To organize work by purpose, create project queues in the task board and choose which queues need confirmation. [Task inbox and goal scheduling](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md)

[![Assistant conversation beside Arranged work, with a checkout task in review and mobile check in progress](assets/user-guide/lumo-work.webp)](assets/user-guide/lumo-work.webp)

*Select an **In review** task in **Arranged work** to see the deliverable and review it.*

In **Settings → Lumo assistant**, select a local agent, account, model, permissions, and dispatch confirmation. Automatic dispatch uses eligible roles by default. Narrow the selection if needed.

## Role mode and automatic collaboration

Configure roles with responsibilities, agents, accounts, and models. Switch a conversation to **Role mode** and send a task. The catalog includes engineering, product, design, quality, delivery, and knowledge roles. You can also create your own or directly assign a task with `@role`.

The coordinator chooses roles for the objective, assigns work, file scopes, and dependencies, and combines the deliverables. Simple tasks can use one role. Complex tasks can run up to three independent assignments in parallel. Work for the same role or with overlapping file scopes runs in sequence.

Each role receives an isolated context with its responsibility, assignment, acceptance criteria, direct dependencies, and handoffs. Roles can retrieve shared objectives, public conversation history, tasks, user guidance, and public deliverables as needed. Private prompts, conversations, and model credentials are kept outside the shared context. New guidance is saved and can change subsequent assignments.

Open **Team console** to see actual participants, statuses, dependencies, wait reasons, shared handoffs, and artifacts. Use the app’s execution controls to pause or resume real tasks.

[![Team console showing assigned roles, tasks, and shared handoffs](assets/user-guide/team-console.webp)](assets/user-guide/team-console.webp)

*Open **Shared handoffs** to verify each role’s notes against the corresponding result.*

Before delivery, an independent role reviews the actual work against the acceptance criteria. It can request fixes and recheck up to five times. With one available role, the system records a self-review and reports that independent review was unavailable. If a role fails or runs out of quota, the run pauses active work and keeps successful results. Explicit resumption continues unfinished work. Review evidence and actual project checks inform the final decision.

## Accounts, models, and usage

Codex and Claude Code support separate named accounts. Sign in and check each account, then select one for a chat or role. Local settings, session-resume identifiers, model caches, and usage are kept per account. Removing an account instance keeps its local sign-in data.

Manage custom models in model settings. CLI capabilities depend on the tool, version, and API protocol. The app explains unsupported combinations. These settings leave other terminals’ global configuration intact.

For **Base URL**, enter the service address or the complete endpoint ending in `/chat/completions`, `/responses`, or `/messages`. Supply the key in **API Key**. Use an address without a query string or account information. Automatic detection tries the protocol for a complete endpoint first. To require a particular protocol, choose it in **Advanced settings → Provider API**.

Lumo shows usage from the agent. Subscription quota windows and reset times appear when the provider supplies them. Unknown usage stays unknown, and a consumption total does not imply a remaining quota.

## Conversation memory

Open **Settings → Agents and collaboration → Conversation memory** to inspect links from preferences, project conventions, and completed work back to their sources. Open a node for the original text, run summary, and conversation. Search and filter records, confirm collection, and pin, disable, or delete entries. Memory deletion preserves the source conversation.

New tasks collect redacted request and response summaries locally by default. Clear long-term preferences are captured automatically, and inferred ones go to review. Project-specific memories stay within that project. General preferences can apply across projects. Current requests take precedence.

Control automatic collection, agent recall, and history compaction separately. Set a recall budget and retention period. Remote analysis is off by default. Selecting an existing model sends redacted content to its provider and may incur charges. Optional local semantic search can reuse a prepared knowledge embedding model without downloading one. Normal recall uses a local keyword index.

When a new agent context needs older indexed chat history, the app can read it on demand and keep recent messages in context. Native resumption, role mode, goals and loops, uncollected history, and earlier attachments keep their existing paths. The recall token budget is an estimate. Use **Clean up expired memory** to preview and confirm deletion. Pinned memories and active long-term conventions are kept.

## Files, tools, and safe rollback

The right workbench opens files, changes, terminals, web pages, and plugins. The browser, file viewer, and terminal have their own tabs. When the workbench is closed, running tools can still be viewed in a floating panel. Narrow windows collapse this panel by default.

Eligible regular tasks can restore files and the corresponding agent context from a pre-run checkpoint. The app checks files, the staging area, and account state, saves a rescue snapshot, and keeps the original session. Unsupported providers, execution modes, or conflicting states stop the operation. Review the checks before confirming. Joint file and agent-session recovery is available on macOS and Linux.

Under **Settings → Storage**, review local databases, chats, attachments, and caches, and locate related chats or tasks. Use **Clean up expired data** to remove expired logs, rebuildable caches, and retired plugin versions according to retention rules. [Data locations](https://github.com/bubugx/lumo/blob/main/docs/data-storage.md)

## Office files and computer apps

A single agent or a role can discover office tools on demand. Ask for a slide deck, a Word document, or an Excel workbook with formulas. The agent can write DOCX, PPTX, or XLSX files to the working directory and open a preview on the right. Sessions without a project use their own working directory.

The viewer supports DOCX, PPTX, XLSX, PDF, Markdown, HTML, images, audio, and video. Excel previews let you switch worksheets and inspect cells and saved formula results for up to 1,000 rows and 100 columns per sheet. They do not recalculate formulas. Save legacy DOC, PPT, or XLS files in a modern format first. Built-in office tools cover basic layout. Complex charts, animations, and precise layouts can require additional file tools and verification.

On macOS, computer app tools can inspect running apps and actual UI elements, click controls, fill text, send shortcuts, and take screenshots. In **System Settings → Privacy & Security**, enable **Accessibility** and **Screen Recording** (or **Screen & System Audio Recording**) for Lumo. Session approval still applies. Password fields are excluded, stale UI nodes must be read again, and role operations are serialized. Windows and Linux can use separately configured computer MCP tools.

## Git workbench

Enable the Git Workspace plugin and open it from **Tools** in the conversation’s right panel. It detects the project’s Git root. Use **Choose repository** to select another directory. The workspace supports staging, committing, fetching, pulling, and pushing. Use the commit graph to inspect branches, mergers, and specific commits, or compare branches, tags, and commits. The branches and stash views support switching, fast-forward merging, and stashing changes.

Agents can read repository status and history on demand. Auto-approval and full-access modes can allow writes in the current repository. **Agent history** shows execution state and before-and-after commits recorded locally. Open a comparison from the record or disable recording per repository.

The hosting view supports GitHub, GitLab, Gitee, and self-hosted services with compatible APIs. Choose an API type and HTTPS hostname with an optional port. Services installed under a URL path prefix are currently unsupported. View requests, CI, reviews, and related changes. Private repositories require account permissions. The token settings link to each service and store tokens separately by hostname.

Gitee supports requests and discussions, with version-bound review and merge unavailable. Available endpoints on other compatible services depend on their version and account permissions. Creating requests, posting comments, submitting reviews, and merging require confirmation. Merge checks the target branch and revision. After an uncertain network failure, check the server state before retrying a write.

## Device connection and multi-computer collaboration

On the controlled computer, open **Settings → Devices and collaboration**. Mobile connection and computer pairing share the **Allow Lumo remote connections** toggle. New installs start with it off. Upgrades keep existing enabled access and earlier trusted session pairings. The toggle governs access to Lumo conversations, tasks, and projects. Paired devices can use remote desktop independently. The device channel uses end-to-end encryption.

### Pair a phone or another computer

Generate a phone QR code or computer pairing string on the controlled computer. Pairing invites contain device keys, expire after five minutes, and should be shared only between your trusted devices.

- **Phone.** Select **Generate phone QR code** under mobile connection. On your phone, open **Devices**, then **Scan to connect** or **Add device**. Use the Android preview or open the web app on iPhone and iPad. [Download Lumo](/download) · [Mobile web app](/mobile/)
- **Computer.** Generate and copy a string under computer pairing. Open the same page on the second computer, select **Add computer**, and paste the string.

[![Phone pairing panel and the Generate phone QR code button](assets/user-guide/device-pairing.webp)](assets/user-guide/device-pairing.webp)

*Generate a QR code on the computer, then scan it from **Devices** on your phone.*

For direct pairing, review the request on the controlled computer and select **Allow connection**. To share the screen, allow screen control for the paired device. Screen control grants display, keyboard, and pointer access. An authorized phone can also help pair other computers and manage their screen-control permissions.

### Control a computer desktop

1. Keep Lumo running and the controlled computer online and unlocked. The app supports active displays on macOS and Windows. On macOS, grant **Screen Recording** and **Accessibility** in system settings, then reopen Lumo. Use **Check desktop permissions** on the controlled computer after pairing.
2. On the phone’s **Devices** page or the other computer’s paired computers list, choose **More → Control computer desktop** for the target. From a computer conversation, the **More** menu can open the current remote computer or a different paired computer. Each computer accepts one controller at a time. Unlock a locked computer locally. Windows secure desktop and some elevated windows restrict control.
3. From a computer, hover over the part of the remote screen you want to scroll and use your mouse or trackpad. Click the picture to type and press Esc to release keyboard control. For text composed with an input method, enter it in the bottom field and select **Send text**. Use **Common shortcuts** for remote app switching, copy, and paste. On a phone, swipe up or down with one finger at the desired spot. Use **Switch display** at the top of the phone or at the bottom of the computer viewer. Disconnecting the selected display returns the viewer to the primary one.
4. During a brief disconnection, the viewer keeps the last frame and pauses input. If the controlled Mac enters system secure input, the viewer hides its picture and pauses input. Input resumes after a new frame arrives. If the computer locks, unlock it locally and reopen the view on your controller.
5. Exit full-screen or move the phone app to the background to stop viewing. On a computer, pause the picture or return to devices or the chat. The controlled computer shows its status and can disconnect the active session in device settings.

**Disconnect this session** retains the pairing so you can reconnect from the same end. To revoke access, choose **Permanently unpair** and confirm. When the relay confirms, old pairing codes stop working and running tasks continue. If confirmation fails on the controlled computer, the computer disables local authorization and can retry unpairing when online. If confirmation fails on the controller, retry there or unpair on the controlled computer. **Remove device** clears the local record only.

### Lumo remote access and device collaboration

When remote access is enabled, paired devices can open conversations, tasks, and projects. A controller can save, rename, and remove computers and switch targets. For a collaborative task, choose a project, executor, and assignment on each computer, dispatch them together, and track status. After all jobs finish, you can generate a summary on a successful computer. Files stay on their original machines. Failures on one computer leave the others running. Respond to approvals in the corresponding device’s chat.

If dispatch is uncertain, select **Check dispatch result**. Lumo checks rather than reruns the work. The remote computer needs to be online and running Lumo. Pairing does not wake a stopped, shut-down, or sleeping computer. The latest 20 collaboration records are retained up to 4 MiB. Long results show when they have been truncated, and you can open the original conversations.

On mobile, open **Assistant** for the current computer. Continue assigning work, inspect **Arranged work**, and open the related chats or tasks to answer, approve, or review. Chats show execution, pictures, and file changes. You can send attachments and transcribed speech. When offline, the app keeps the last known state and syncs when reconnected. [Mobile guide](https://github.com/bubugx/lumo/blob/main/docs/mobile.md)

[![Arranged work on mobile, showing projects, progress, and task actions](assets/user-guide/mobile-lumo.webp)](assets/user-guide/mobile-lumo.webp)

*Open **Arranged work** to return to the session running a task or manage the task itself.*

## External tool access

Open **Tasks → Access and testing → External MCP / HTTP**, enable the endpoint, and add a client. The script or service initiates OAuth and you choose its projects and allowed actions in Lumo. For example, give a release script permission to create acceptance tasks in a single project. The client can then submit with its token while authorized. [External MCP and HTTP setup](https://github.com/bubugx/lumo/blob/main/docs/task-inbox.md#外部-mcp--http-如何接入)

## Plugins and designs

Install, enable, and manage desktop plugins in **Tools → Plugins**. Enabled logic-only plugins start in the background after the workbench is visible. Lumo starts plugin-tool instances on demand when an agent invokes them. Background instances can run after closing the main window and stop when you quit Lumo.

Knowledge Space searches local documents. Design can create, import, and edit design files in the right panel. Send a selection into the conversation and let the agent read or edit authorized design data through tools. [Plugin marketplace](/plugins)

Manage Figma tokens in plugin settings. A personal token can be used with a manually added file link. Keep tokens out of chat. Retry at the indicated reset time if the provider rate-limits requests.

Enabled plugins with declared notification permission can send local system notifications tagged with the plugin name. For permissions, packaging, and the host API see **Tools → Plugins → Developer docs**. [Plugin developer guide](/docs/plugins)

See the [role catalog](https://github.com/bubugx/lumo/blob/main/docs/role-catalog.md) for built-in role categories and sources.
