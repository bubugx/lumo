# Contributing to Lumo

欢迎提交安装反馈、文档改进和插件示例。遇到问题时，请带上 Lumo 版本、系统、Agent CLI 版本和复现步骤。中文开发环境和验证命令见 [本机开发](docs/local-development.md)。

## Pick a first contribution

- **Verify an installation.** Try the current release on macOS or Windows
  and report unclear steps or incorrect platform detection. Include your OS
  version, CPU architecture, and the asset you downloaded.
  [Latest release](https://github.com/bubugx/lumo/releases/latest)
- **Improve a guide.** Follow the setup, notification, or plugin guide and
  open a small pull request with the steps you verified.
  [User guide](docs/user-guide.md) · [Notification setup](docs/notifications.md)
- **Build a plugin.** Follow the three-file example and import the directory
  in the desktop app. If a host API behaves differently from the guide,
  include a minimal manifest, the invocation, and what happened.
  [Plugin development](docs/plugin-api.md#2-五分钟创建一个插件)

## Run from source

Install Node.js 22.13 or newer, pnpm 10.33.0, stable Rust, and the Tauri 2
prerequisites for your operating system. Fork the repository on GitHub, then
replace `YOUR_GITHUB_USERNAME` with your account name.
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
git clone https://github.com/YOUR_GITHUB_USERNAME/lumo.git
cd lumo
git switch -c my-change
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run dev:server
```

Run `pnpm run desktop` in a second terminal from the repository root. You
can preview the UI in a browser with `pnpm run dev`. Use the desktop app to
verify agent processes, the terminal, and local file operations.
[Local development](docs/local-development.md)

## Open an issue or pull request

- Search existing issues before filing a report. Include expected and actual
  behavior, reproduction steps, and the relevant versions. Remove credentials
  and private project data from logs and screenshots. [Issues](https://github.com/bubugx/lumo/issues)
- Keep pull requests focused. Describe the affected workflow, list the checks
  you ran, and include a screenshot or recording for a visible change.
  For code changes, run `pnpm run check` and `pnpm test`. For a docs change,
  verify the links and any commands you changed.
