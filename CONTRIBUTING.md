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
git switch -c feature/my-change
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run dev:server
```

Run `pnpm run desktop` in a second terminal from the repository root. You
can preview the UI in a browser with `pnpm run dev`. Use the desktop app to
verify agent processes, the terminal, and local file operations.
[Local development](docs/local-development.md)

## TypeScript and formatting

Write application, shared package, plugin, and test code in `.ts` / `.tsx`.
JavaScript is reserved for build, maintenance, platform configuration, and test
fixture executables. Plugin `index.js` / `panel.html` files are generated assets;
edit their TypeScript sources instead. Native browser, macOS, and editor scripts
are also authored in TypeScript and compiled when Cargo builds the desktop app.

Author browser and shared styles in `.less`; Vite and `@lumo/plugin-build`
compile them to CSS. Keep theme values as CSS custom properties so runtime theme
switching continues to work. Native editor runtime CSS, third-party styles, and
React Native TypeScript styles use their platform formats. Frontend QA bundles
use `scripts/lib/build-frontend.mjs` to compile the same Less sources.

Plugin manifests and the npm `files` list must point at the generated `index.js`
and `panel.html`, even when their source files are TypeScript or Less.

Use the repository ESLint, Prettier, and EditorConfig settings. Source files should
stay readable; production bundlers may optimize generated output. Generated assets,
vendor code, and dependency directories are excluded from formatting and linting.

```sh
pnpm run lint          # ESLint, including the TypeScript source-file rule
pnpm run lint:fix      # Apply safe ESLint fixes
pnpm run format       # Format source and configuration files
pnpm run format:check # Verify formatting without writing
pnpm run check        # Lint, formatting, contracts, architecture, workspace types
pnpm test
```

Newly migrated workspaces share `tsconfig.base.json` and run real TypeScript
checks, including their tests. Desktop, Mobile, and AgentPlay Viewer retain their
existing strict settings; the migrated dynamic plugin boundaries can be tightened
incrementally. On Node.js 22.13–22.17, add `--experimental-strip-types` when running
a maintenance script directly if it imports TypeScript; package scripts already
include the required flag.

## Open an issue or pull request

- Search existing issues before filing a report. Include expected and actual
  behavior, reproduction steps, and the relevant versions. Remove credentials
  and private project data from logs and screenshots. [Issues](https://github.com/bubugx/lumo/issues)
- Keep pull requests focused. Describe the affected workflow, list the checks
  you ran, and include a screenshot or recording for a visible change.
  For code changes, run `pnpm run check` and `pnpm test`. For a docs change,
  verify the links and any commands you changed.

Use `feature/<topic>` for features, `fix/<topic>` for fixes, and `perf/<topic>` for performance work. Open a pull request to `main` and wait for the required `Verified` check. Maintainers use `release/vX.Y.Z` and the matching tag for [client releases](docs/client-release-pipeline.md).
