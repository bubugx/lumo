"""Build a branded DMG without driving Finder or asking for Automation access.

The native app has already been built and signed by Tauri. Only this temporary
volume is changed; /Applications and the user's Lumo data are never written.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

from ds_store import DSStore
from mac_alias import Alias

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "apps/desktop/src-tauri/installer"


def run(*args, capture=False):
    return subprocess.run([str(x) for x in args], check=True, stdout=subprocess.PIPE if capture else None).stdout


def build(app, destination, development=False):
    if sys.platform != "darwin":
        raise SystemExit("macOS 安装镜像必须在 macOS 上构建")
    if not (app / "Contents/MacOS/lumo").is_file():
        raise SystemExit("找不到 Lumo.app，请先完成 Tauri release 构建")
    layout = json.loads((ART / "layout.json").read_text())
    # Refuse to package an app whose existing signature is no longer valid.
    run("codesign", "--verify", "--deep", "--strict", app)
    run("node", ROOT / "scripts/macos-signing.mjs", app, *(["--development"] if development else []))
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lumo-installer-") as temporary:
        temporary = Path(temporary)
        writable = temporary / "working.dmg"
        mount = temporary / "volume"
        mount.mkdir()
        size = sum(p.stat().st_size for p in app.rglob("*") if p.is_file())
        megabytes = max(100, (size // (1024 * 1024)) * 2 + 32)
        run("hdiutil", "create", "-size", f"{megabytes}m", "-fs", "HFS+", "-volname", "Lumo", "-type", "UDIF", writable)
        run("hdiutil", "attach", "-quiet", "-readwrite", "-noautoopen", "-nobrowse", "-mountpoint", mount, writable)
        mounted = True
        try:
            run("ditto", app, mount / "Lumo.app")
            (mount / "应用程序").symlink_to("/Applications", target_is_directory=True)
            background = mount / ".background"
            background.mkdir()
            shutil.copy2(ART / "background-retina.tiff", background / "installer.tiff")
            shutil.copy2(app / "Contents/Resources/icon.icns", mount / ".VolumeIcon.icns")
            x, y, width, height = (layout["window"][key] for key in ("x", "y", "width", "height"))
            with DSStore.open(str(mount / ".DS_Store"), "w+") as store:
                store["."]["vSrn"] = ("long", 1)
                store["."]["icvl"] = ("type", b"icnv")
                store["."]["bwsp"] = {
                    "WindowBounds": f"{{{{{x}, {y}}}, {{{width}, {height}}}}}",
                    "ShowToolbar": False, "ShowStatusBar": False,
                    "ShowPathbar": False, "ShowSidebar": False,
                    "ContainerShowSidebar": False, "ShowTabView": False,
                    "SidebarWidth": 0, "PreviewPaneVisibility": False,
                }
                store["."]["icvp"] = {
                    "viewOptionsVersion": 1, "backgroundType": 2,
                    "backgroundImageAlias": Alias.for_file(str(background / "installer.tiff")).to_bytes(),
                    "backgroundColorRed": 1.0, "backgroundColorGreen": 1.0, "backgroundColorBlue": 1.0,
                    "gridOffsetX": 0.0, "gridOffsetY": 0.0, "gridSpacing": 100.0,
                    "arrangeBy": "none", "iconSize": float(layout["iconSize"]),
                    "textSize": float(layout["textSize"]), "labelOnBottom": True,
                    "showItemInfo": False, "showIconPreview": False,
                    "scrollPositionX": 0.0, "scrollPositionY": 0.0,
                }
                store["Lumo.app"]["Iloc"] = tuple(layout["app"][key] for key in ("x", "y"))
                store["应用程序"]["Iloc"] = tuple(layout["applications"][key] for key in ("x", "y"))
            # These tools operate on this volume only; they do not control Finder.
            run("/usr/bin/SetFile", "-a", "C", mount)
            # Apple Silicon no longer supports bless --openfolder.
            run("bless", "--folder", mount, *([] if platform.machine() == "arm64" else ["--openfolder", mount]))
            run("sync")
            run("hdiutil", "detach", "-quiet", mount)
            mounted = False
            # Conversion writes a new file; the previous release survives any failure.
            final = temporary / "Lumo.dmg"
            run("hdiutil", "convert", "-quiet", writable, "-format", "UDZO", "-imagekey", "zlib-level=9", "-o", final)
            run("hdiutil", "verify", "-quiet", final)
            os.replace(final, destination)
        finally:
            if mounted:
                subprocess.run(["hdiutil", "detach", "-quiet", "-force", str(mount)], check=False)
    print(f"Lumo 品牌安装镜像：{destination}（{destination.stat().st_size / 1048576:.2f} MiB）")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--development", action="store_true")
    args = parser.parse_args()
    build(args.app.resolve(), args.output.resolve(), args.development)
