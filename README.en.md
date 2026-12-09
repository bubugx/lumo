# Lumo

Lumo is a local-first desktop workbench for coding agents such as Codex,
Claude Code, Gemini CLI, and OpenCode. Bring your existing agent and keep
project files, task history, and deliverables together. Run a task yourself
or hand it off between agents for planning, implementation, and review.

[简体中文](README.md) · [Download](https://github.com/bubugx/lumo/releases/latest) ·
[Website](https://lumo.org.cn) · [Contributing](CONTRIBUTING.md)

![Lumo desktop workbench showing a project, an agent session, and task tools](apps/web/public/screenshots/workbench-1440.webp)

## Try it with an existing project

1. Download the desktop release for macOS (Apple Silicon or Intel) or
   Windows x64. [GitHub Releases](https://github.com/bubugx/lumo/releases/latest)
2. Detect an agent you already use in Lumo’s agent configuration. You can
   keep the agent’s account and model settings. [Agent setup](docs/user-guide.md)
3. Open a project and ask the agent to review a small change. Follow its
   execution and inspect the resulting files or diff in the workbench.

> Review the latest change in this repository. Summarize the behavior it changes
> and suggest checks to run before merging. Ask before editing any files.

Core desktop use requires no Lumo account. Agent authentication and model
usage follow the provider you configure. Project files and session history
are stored locally. Agent providers can receive context when you use their
services. [Data storage](docs/data-storage.md)

## What you can do

- Assign planning, engineering, and review roles to different agents. Follow
  task dependencies and handoffs in the collaboration view. [Role catalog](docs/role-catalog.md)
- Deliver recurring work through the desktop scheduler. A running desktop
  can send summaries to configured channels such as Slack, Telegram, and
  Feishu. [Notifications](docs/notifications.md)
- Extend the workbench with plugins, MCP servers, skills, and project knowledge.
  Start with a three-file plugin that you can import from a local directory.
  [Plugin development](docs/plugin-api.md#2-五分钟创建一个插件)
- Connect a phone to an online desktop or host the relay, plugin catalog, and
  update services under your own domain. Agents still run on the desktop.
  [Self-hosting](docs/self-hosting.md)

## Build and contribute

You can start with an installation report, a documentation improvement, or
a small plugin. Fork the repository to work on a patch and use a pull
request to share it. [Contributing](CONTRIBUTING.md)

The desktop app uses Tauri 2. The workspace includes the API, public site,
publisher console, mobile client, and plugins. [Local development](docs/local-development.md)

Lumo’s own code is licensed under Apache 2.0. Bundled third-party components
and separately licensed plugins retain their own terms.
[License](LICENSE) · [Third-party notices](docs/third-party/)
