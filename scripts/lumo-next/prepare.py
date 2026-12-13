"""Reuse the original campaign's Mandarin voice, timing and score pipeline."""
import asyncio
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("original_promo", ROOT / "scripts/lumo-promo/prepare.py")
promo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(promo)
promo.OUT = ROOT / "exports/lumo-next"
promo.WORK = promo.OUT / "work"
promo.WORK.mkdir(parents=True, exist_ok=True)
promo.SCENES = json.loads((Path(__file__).parent / "scenes.json").read_text())
assert len({s["id"] for s in promo.SCENES}) == len(promo.SCENES)
assert abs(sum(s["duration"] for s in promo.SCENES) - 50) < .001

if __name__ == "__main__":
    asyncio.run(promo.prepare_voice())
    promo.prepare_music()
    promo.mix()
    print("Lumo capability film: narration, score and captions ready.", flush=True)
