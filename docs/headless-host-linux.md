# Linux Headless Host

Lumo uses the same binary for the desktop app, CLI, and background Host. A
background Host can start with an empty project list. It restores previously
authorized desktop and mobile pairings when remote collaboration is enabled.

Install a release package from the [Linux download page](https://lumo.org.cn/download?platform=linux-x64), or follow the [Headless CLI guide](https://lumo.org.cn/docs/guide/headless) for installation, task submission and remote pairing.

## Build the installers

Build on the target Linux architecture with Node, pnpm, Rust, and Tauri's
GTK 3, WebKitGTK 4.1 and AppIndicator development packages. The AppImage
bundler also needs its Linux packaging tools.

```sh
LUMO_PUBLIC_ORIGIN=https://your-lumo-service.example pnpm run package:headless-host:linux
```

The build writes one `.deb`, one `.rpm` and one `.AppImage` to
`work/headless-host-linux-packages`. The Debian and RPM packages install
`/usr/bin/lumo` and `/usr/lib/systemd/user/lumo-headless-host.service`.
If the AppImage runtime download is unavailable during packaging, set
`LDAI_RUNTIME_FILE` to a verified runtime file for the target architecture.

The AppImage runs directly after `chmod +x`. To run it as a background
Host, use `Lumo.AppImage --headless-host` with the downloaded filename.
Install Xvfb and xdpyinfo on servers without a desktop session.

## Run with systemd

Install the package, then run the following commands as the user who owns
the workspaces and Agent configuration.

```sh
systemctl --user daemon-reload
systemctl --user enable --now lumo-headless-host.service
lumo host status
journalctl --user -u lumo-headless-host.service
```

The service uses the same `~/.lumo` data directory as the desktop app and
CLI. Stop the desktop app before starting the background Host under the
same account. The data directory lock allows one writer. Linux starts an
Xvfb display when the session has no reachable display. To keep the user
service available after logout and start it at boot, an administrator can
enable lingering for that user with `loginctl enable-linger USER`.

After updating the package, reload the user units and restart the service
when no tasks are active. The existing profile stays in `~/.lumo`. systemd
sends SIGTERM to the Host on restart and uses journald for log retention
and rotation.

```sh
systemctl --user daemon-reload
systemctl --user restart lumo-headless-host.service
```
