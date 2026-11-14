#!/usr/bin/env python3
"""Adapt llvm-rc's CLI to Zig's Microsoft-compatible resource compiler.

Used only on cross-build hosts without llvm-rc. Requires an installed Zig;
this script compiles actual .res files, including the app icon and manifest.
"""
import os
from pathlib import Path
import shutil
import sys

root = Path(__file__).resolve().parent.parent
zig = os.environ.get('LUMO_ZIG') or shutil.which('zig')
if not zig:
    candidates = list((root / '.tools/python/lib').glob('python*/site-packages/ziglang/zig'))
    if candidates:
        zig = str(candidates[0])
if not zig:
    raise SystemExit('Install Zig or set LUMO_ZIG for Windows resource compilation')
args = ['/:no-preprocess' if arg == '/no-preprocess' else arg for arg in sys.argv[1:]]
if args and '--' not in args and args[-1].startswith('/') and args[-1].endswith('.rc'):
    args.insert(len(args) - 1, '--')
os.execv(zig, [zig, 'rc', *args])
