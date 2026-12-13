"""Serve the capability film with the original player's byte-range support."""
from functools import partial
from http.server import ThreadingHTTPServer
import importlib.util
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("promo_server", ROOT / "scripts/lumo-promo/serve.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
port = int(sys.argv[1]) if len(sys.argv) > 1 else 16403
print(f"Lumo capability film: http://127.0.0.1:{port}/", flush=True)
ThreadingHTTPServer(("127.0.0.1", port), partial(module.VideoHandler, directory=str(ROOT / "exports/lumo-next"))).serve_forever()
