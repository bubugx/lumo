# Lumo Server on Linux

Lumo Server runs the execution engine, project and conversation storage, and
paired-client relay connections. Its standalone binary runs without a desktop
login, GTK, WebKitGTK, or a virtual display. The Server and desktop edition
take the same lock when opening the same profile. Starting a local CLI again
connects to the running Host. The default profile lives at `~/.lumo`.

## Download and install

Run `uname -m` on the execution machine. Choose **x86-64** for `x86_64`
or **ARM64** for `aarch64`. Both architectures are available in two formats
starting with `0.4.0-beta` and require glibc 2.39 or later. Run
`getconf GNU_LIBC_VERSION` to check.
[x86-64 download](https://lumo.org.cn/download?channel=beta&platform=linux-x64&package=deb) · [ARM64 download](https://lumo.org.cn/download?channel=beta&platform=linux-arm64&package=deb)

| Format | When to use it |
| --- | --- |
| `.deb` | Install with `apt` on Ubuntu 24.04 or a compatible Debian-based system. The package includes `lumo` and its systemd user service. |
| `.tar.gz` | Extract the CLI and run it on a compatible Linux distribution. You can install it in your home directory without administrator access. |

On a computer with a Linux desktop, you can select the Lumo Desktop AppImage
on the same download page to open the graphical client.

For a DEB installation, replace `FILE.deb` with the downloaded filename.

```sh
sudo apt install ./FILE.deb
lumo --version
```

For the standalone archive, run these commands from the download directory.
Replace `FILE.tar.gz` with the downloaded filename.

```sh
tar -xzf FILE.tar.gz
install -D -m 755 lumo ~/.local/bin/lumo
export PATH="$HOME/.local/bin:$PATH"
lumo --version
```

## Build from source

Build on Ubuntu 24.04 for the target architecture with Rust, a C compiler and
`pkg-config`. The standalone build uses `--no-default-features`, with no Node
or GUI toolchain needed. Set `VITE_LUMO_API` to your relay URL if you want a
default pairing server baked into the binary. An explicit `--server` also works.

```sh
VITE_LUMO_API=https://your-lumo-service.example bash scripts/build-headless-host-linux-package.sh
```

The script produces an architecture-specific `lumo-server_*.tar.gz` in
`work/headless-host-linux-packages`. On Debian-based build hosts it also
produces a `.deb` installing the CLI to `/usr/bin/lumo` and a systemd user
unit. For the archive, extract it and put the `lumo` executable on your PATH.
Use a separate controller machine or a distinct profile for the desktop client.

## Start and connect

```sh
lumo serve
# From another terminal
lumo connect --json
lumo chat --project .
lumo host catalog
lumo run --project /path/to/project "Review the current changes"
lumo host sessions
lumo chat --session SESSION_ID
```

For scripts, add `--fail-on-error` to `lumo run` to exit with code 1 when a
followed task fails, is interrupted, or is cancelled. The task record remains
available on stdout with `--json`. Check `status` for pauses and pending
approvals. Loop tasks and `--follow false` return a submission receipt.

In a session, type `/help` for commands and `/exit` to return to the shell.
Starting with `0.4.1-beta`, run `lumo` from a project
directory to start the Host and enter a session. Run `lumo connect` for an
interactive connection to an existing Host or `lumo connect --status` to check
it and exit. On `0.4.0-beta`, `lumo connect` performs the status check and
`lumo chat --project .` opens the session.

Use `lumo host start` to detach from the terminal and `lumo host stop` to
request a graceful shutdown. `lumo host status --json` reports the PID and
whether the workbench is ready. Subsequent local CLI commands reuse the
running instance for the same data directory. On a computer with the desktop
edition, its window and local CLI share that instance. A client on another
computer pairs with the Linux Server over the relay.

An existing local Codex or Claude Code install can
use its normal account login. For an existing Lumo profile, the Server also
reads saved Agent and model settings.

### Configure Agents and models after installation

After installing Codex or Claude Code on the execution machine, discover them
from the same OS account. Discovery adds missing Agents and preserves settings
for existing IDs. To specify a custom executable, pass its absolute path in
the Agent document.

```sh
lumo host agent discover
lumo host agent save --file agent.json
lumo host profile save --file -
lumo host catalog
```

`agent.json` contains an `agent` object with `id`, `name`, `protocol`, `command`
and `args`. For A2A, use `protocol: "a2a"`, `command: ""`, `args: []`, and an
`a2a` object with `url`, `version`, `binding` and `streaming`. The outer object
accepts `token` and `headers` as an array of name/value pairs.

A model document contains `profile` with `id`, `name`, `protocol`, `baseUrl`
and `model`. Supply the optional `apiKey` and `headers` map in the outer object.
For example, send the following shape to standard input using a local secret
store or a file readable only by the execution account.

```json
{
  "profile": {
    "id": "team-model",
    "name": "Team model",
    "protocol": "responses",
    "baseUrl": "https://models.example.com/v1",
    "model": "model-id"
  },
  "apiKey": "REPLACE_WITH_KEY",
  "headers": { "X-Organization": "example" }
}
```

Credentials are stored separately from the workspace. Use `headers: {}` to
clear custom model headers. When changing a model URL with saved credentials,
provide `apiKey` or `headers` for the new endpoint.

## Pair desktop or mobile

```sh
lumo host pair create --kind desktop --server https://your-lumo-service.example
lumo host pair list
lumo host pair approve INVITATION_ID
```

Paste the generated pairing code in the desktop client's Devices &
Collaboration settings. For the mobile app, use
`lumo host pair create --kind mobile --server https://your-lumo-service.example --json`
and open the returned `link` on the phone. To pair through the mobile client's
scanner, display a QR code containing that link. Open the invitation on the
client before approving it on the Server. Each device has its own invitation.
The Server reconnects approved pairings when it restarts. Use
`lumo host pair revoke INVITATION_ID` to revoke a device.

## Run with systemd

After installing the DEB, run these commands as the OS user who owns the
projects and Agent configuration. The DEB installs the unit shown here.
For an archive installed in your home directory, use `lumo host start` for
background operation.

```sh
systemctl --user daemon-reload
systemctl --user enable --now lumo-headless-host.service
lumo host status
journalctl --user -u lumo-headless-host.service
```

The unit starts `lumo serve`. To start at boot and remain available after
logout, configure lingering for that user with `loginctl enable-linger USER`.
After installing an update, reload the user units and restart the service when
active tasks are finished.

## Standalone coverage

The CLI and paired devices use the same projects, conversations, and approvals.
Open Assistant on either paired client to use the Server's saved Agent and model
settings. Delegated work continues on the Server and its result returns to the
Assistant conversation. The task inbox supports creating and starting tasks,
adding timeline notes, and reviewing completed work.

From a paired desktop conversation, you can browse and edit workspace files
and open files linked by an Assistant response. The Server supports Git
checkpoints and restore through the workbench protocol when Git is installed
on the execution machine.

Open Schedules on a paired desktop or phone to create, run, or pause a plan.
Schedules use the Server's local time zone and keep running while both clients
are disconnected. A plan can return a result or propose work in the task inbox.
Agents can search project knowledge attached to their current turn. The Server
also supports conversation memory and project recall from Assistant. Agents can
use the `schedules` and `resources` MCP modules to manage plans and shared files.
Schedule changes use the same record revisions as the workbench. Resource tools
default to the active project and can also work with the global library.

### Outbound notifications

From the OS account running the Server, save an external channel from a JSON
file using the same channel shape as desktop settings. A Webhook channel uses
`id`, `name`, `enabled`, `kind: "webhook"`, and `config.webhookUrl`. Its optional
`config.token` is stored with the Server's credentials. Use `--file -` to read
JSON from standard input.

```sh
lumo host notifications save --file channel.json
lumo host notifications list
lumo host notifications test CHANNEL_ID
lumo host notifications remove CHANNEL_ID
```

Select the channel in the paired desktop schedule editor. On a
terminal run, the Server sends the result and records delivery status even
when every client is disconnected. If the Server stops during delivery, a
reserved receipt is recorded as unconfirmed. The Server retains the receipt to
prevent a duplicate delivery on restart. System notifications and interactive
channel login interfaces remain part of the desktop edition.

The task center's automation settings can use the same channels for pending
approvals, execution failures and deliveries awaiting review.

In a paired conversation, use the existing Agent, model and permission
controls. The Linux Server saves the selection in that session, so the
next turn opened from the CLI uses the same settings.

### Workflows

Import and enable the Workflow Studio manifest on the Server. To create a
definition from an exported graph, wrap it in a JSON document with
`definition`, `sessionId`, and a stable `requestId`. The start document uses
`workflowId`, `sessionId`, `text`, and a fresh `requestId` for each execution.

```sh
lumo host plugin import --file lumo.plugin.json
lumo host plugin enable lumo.workflow-studio
lumo host workflow create --file definition.json
lumo host workflow start --file execution.json
lumo host workflow runs
lumo host workflow status RUN_ID
```

The Server saves run progress and reports the current question in
`lumo host workflow status RUN_ID`. To continue, pass a JSON file containing the
run `id`, `questionId`, and answer `text` to
`lumo host workflow answer --file answer.json`. The graphical editor is
available in the desktop Workflow Studio plugin.

### Native plugin tools and events

Import a supported `lumo.plugin.json` on the execution machine. The Server uses
its native Git, Requirements, and Deployment handlers. Installed plugin
permissions, current session or workspace scope, and write approvals still
apply. Plugin panel scripts and WebView commands run in the desktop edition.

```sh
lumo host plugin import --file lumo.plugin.json
lumo host plugin enable PLUGIN_ID
lumo host plugin list
```

For Deployment, use `lumo host plugin deploy lumo.deploy --file deployment.json`
to manage the Server's SSH configuration and bind an environment to a session.
The JSON contains `action`, `args`, and `sessionId` for session-specific
actions such as `bind`. Agents use the normal approval flow when running an
operation against a bound environment.

A local publisher with `concierge.push` in its manifest can send `notify`
events, or `wake` events after the user enables automatic wake-up. Wake-up
starts disabled. A push JSON contains `idempotencyKey`, `mode`, `text`, and
optional `title` and `workspaceIds`. Reuse the same key to recover the original
receipt when retrying a request. The local CLI takes the plugin identifier from
the publisher's host invocation.

```sh
lumo host plugin wake on
lumo host plugin push PLUGIN_ID --file event.json
lumo host plugin wake off
```

The standalone regression scripts use an isolated data directory and a local
relay. Run `node scripts/verify-headless-host.mjs` and
`node --experimental-strip-types scripts/verify-headless-host-relay.mjs` with
`LUMO_HEADLESS_BINARY` set to the extracted Server binary.
