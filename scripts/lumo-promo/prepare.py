"""Generate neural Mandarin narration, timed captions and an original synth score."""
import asyncio
import json
import math
import os
from pathlib import Path
import re
import subprocess
import wave

import edge_tts
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "exports/lumo-promo-v2"
WORK = OUT / "work"
WORK.mkdir(parents=True, exist_ok=True)
SCENES = json.loads((Path(__file__).parent / "scenes.json").read_text())
FFMPEG = os.environ.get("LUMO_FFMPEG", "ffmpeg")
SR = 48000
# The first cut stretched the raw narration at varying rates. Its weighted mean
# was 0.93405567127. Keep a fixed rate equal to 1.6 times that measured baseline.
VOICE_SPEED = 0.9340556712704455 * 1.6


def run(*args):
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], check=True)


def wav_read(p):
    with wave.open(str(p)) as f:
        return np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768


def wav_write(p, a, channels=1):
    with wave.open(str(p), "wb") as f:
        f.setnchannels(channels)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((np.clip(a, -1, 1) * 32767).astype(np.int16).tobytes())


async def voice(scene):
    mp3 = WORK / f"{scene['id']}-voice.mp3"
    boundary = WORK / f"{scene['id']}-boundary.json"
    text_cache = WORK / f"{scene['id']}-voice.txt"
    if mp3.exists() and boundary.exists() and (not text_cache.exists() or text_cache.read_text() == scene["voice"]):
        text_cache.write_text(scene["voice"])
        return json.loads(boundary.read_text())
    print(f"Narration: {scene['id']}", flush=True)
    for attempt in range(3):
        try:
            speech = edge_tts.Communicate(scene["voice"], "zh-CN-YunxiNeural", rate="-2%", boundary="WordBoundary")
            marks = []
            with mp3.open("wb") as f:
                async for chunk in speech.stream():
                    if chunk["type"] == "audio":
                        f.write(chunk["data"])
                    elif chunk["type"] == "WordBoundary":
                        marks.append({"text": chunk["text"], "start": chunk["offset"] / 1e7, "end": (chunk["offset"] + chunk["duration"]) / 1e7})
            boundary.write_text(json.dumps(marks, ensure_ascii=False))
            text_cache.write_text(scene["voice"])
            return marks
        except Exception:
            if attempt == 2:
                raise
            await asyncio.sleep(2)


def clean(s):
    return re.sub(r"[^\w\u4e00-\u9fff]", "", s).lower()


def stamp(sec):
    n = round(sec * 1000)
    return f"{n // 3600000:02}:{n // 60000 % 60:02}:{n // 1000 % 60:02},{n % 1000:03}"


async def prepare_voice():
    total = sum(s["duration"] for s in SCENES)
    full = np.zeros(round(total * SR), np.float32)
    captions = []
    start = 0
    for scene in SCENES:
        marks = await voice(scene)
        raw = WORK / f"{scene['id']}-raw.wav"
        run("-i", WORK / f"{scene['id']}-voice.mp3", "-ar", SR, "-ac", 1, raw)
        audio = wav_read(raw)
        duration = len(audio) / SR
        room = scene["duration"] - 0.4
        speed = VOICE_SPEED
        if duration / speed > room + 0.1:
            raise ValueError(f"{scene['id']} requires {duration / speed + 0.5:.2f}s at the fixed 1.6× rate, allocated {scene['duration']}s")
        fitted = WORK / f"{scene['id']}-fitted.wav"
        run("-i", raw, "-af", f"atempo={speed:.7f},afade=t=in:d=0.035,afade=t=out:st={max(0, duration/speed-0.08):.4f}:d=0.08", "-ar", SR, fitted)
        audio = wav_read(fitted)
        offset = start + 0.24
        i = round(offset * SR)
        full[i:i + len(audio)] = audio[:len(full) - i]
        normalized = "".join(clean(m["text"]) for m in marks)
        char_marks = []
        for m in marks:
            token = clean(m["text"])
            for k, _ in enumerate(token):
                char_marks.append(m["start"] + (m["end"] - m["start"]) * k / max(1, len(token)))
        consumed = 0
        for line in scene["captions"]:
            token = clean(line)
            found = normalized.find(token, consumed)
            if found < 0:
                found = consumed
            if char_marks:
                a = char_marks[min(found, len(char_marks)-1)] / speed + offset
                end_idx = found + len(token)
                b = (marks[-1]["end"] if end_idx >= len(char_marks) else char_marks[end_idx]) / speed + offset
            else:
                a, b = offset, offset + len(audio) / SR
            consumed = found + len(token)
            captions.append({"start": round(a, 3), "end": round(min(start + scene["duration"] - 0.15, max(a+1.0, b+0.22)), 3), "text": line})
        scene["start"] = start
        scene["voiceDuration"] = round(len(audio) / SR, 3)
        scene["speedVsV1"] = 1.6
        print(f"  {scene['id']}: voice {len(audio)/SR:.2f}s / scene {scene['duration']}s", flush=True)
        start += scene["duration"]
    for i in range(len(captions)-1):
        captions[i]["end"] = min(captions[i]["end"], captions[i+1]["start"] - 0.04)
    wav_write(WORK / "narration-raw.wav", full)
    run("-i", WORK / "narration-raw.wav", "-af", "highpass=f=75,loudnorm=I=-16:TP=-2:LRA=7", "-ar", SR, WORK / "narration.wav")
    (OUT / "captions.json").write_text(json.dumps(captions, ensure_ascii=False, indent=2))
    (OUT / "lumo-promo.srt").write_text("\n\n".join(f"{i+1}\n{stamp(c['start'])} --> {stamp(c['end'])}\n{c['text']}" for i, c in enumerate(captions)) + "\n")
    (WORK / "timeline.json").write_text(json.dumps(SCENES, ensure_ascii=False, indent=2))


def prepare_music():
    print("Composing original electronic score...", flush=True)
    duration = sum(s["duration"] for s in SCENES)
    n = round(duration * SR)
    music = np.zeros((n, 2), np.float32)
    rng = np.random.default_rng(1706)
    bpm = 116
    beat = 60 / bpm
    bar = 4 * beat
    roots = [38, 34, 41, 36]  # D minor / B-flat / F / C

    def freq(m):
        return 440 * 2 ** ((m - 69) / 12)

    def add(sound, start, pan=0.0):
        a = max(0, round(start * SR))
        if a >= n:
            return
        sound = sound[:n-a]
        music[a:a+len(sound), 0] += sound * math.sqrt((1-pan)/2)
        music[a:a+len(sound), 1] += sound * math.sqrt((1+pan)/2)

    # Warm, slowly moving pads with a restrained stereo field.
    for k, st in enumerate(np.arange(0, duration, bar*2)):
        root = roots[k % 4] + 24
        third = 3 if k % 4 == 0 else 4
        t = np.arange(round((bar*2+1.2)*SR)) / SR
        env = np.minimum(t / 1.5, 1) * np.clip((bar*2+1.2-t)/1.8, 0, 1)
        for j, note in enumerate([root, root+third, root+7, root+12]):
            f = freq(note)
            sound = (np.sin(2*np.pi*f*t + 0.12*np.sin(0.8*t)) + 0.32*np.sin(2*np.pi*(f*1.002)*t) + 0.13*np.sin(2*np.pi*2*f*t)) * env * 0.024
            add(sound, st, (j-1.5)*0.32)

    # A small arpeggio enters after the brand introduction.
    for k, st in enumerate(np.arange(9, duration-1, beat/2)):
        chord = int(st // (bar*2)) % 4
        note = roots[chord] + 36 + [0, 7, 12, 7, 3 if chord == 0 else 4, 7, 14, 12][k % 8]
        t = np.arange(round(0.65*SR)) / SR
        env = (1-np.exp(-t*160))*np.exp(-t*6.8)
        sound = (np.sin(2*np.pi*freq(note)*t) + .18*np.sin(2*np.pi*freq(note)*2*t)) * env * .035
        if 33 < st < 44 or st > 80:
            sound *= .65
        add(sound, st, .55*np.sin(k*.7))
        add(sound*.27, st+beat*.75, -.55*np.sin(k*.7))

    # Deep pulse, small closed hats, and a soft synthetic snare.
    for k, st in enumerate(np.arange(19, duration-4, beat)):
        t = np.arange(round(.33*SR))/SR
        kick = np.sin(2*np.pi*(46*t + 7*(1-np.exp(-t*25)))) * np.exp(-t*18) * .12
        if k % 4 in (0, 2):
            add(kick, st)
        ht = np.arange(round(.065*SR))/SR
        noise = rng.normal(0, 1, len(ht)).astype(np.float32)
        hp = np.concatenate([[0], np.diff(noise)])
        add(hp*np.exp(-ht*80)*.008, st+beat/2, .35)
        if k % 4 == 2:
            nt = np.arange(round(.16*SR))/SR
            add(rng.normal(0,1,len(nt))*np.exp(-nt*35)*.011, st, -.2)

    # Transition swells and precise interface chimes.
    cursor = 0
    for scene in SCENES:
        if cursor > 0:
            t = np.arange(round(.9*SR))/SR
            noise = rng.normal(0,1,len(t)).astype(np.float32)
            smooth = np.convolve(noise, np.ones(35)/35, mode="same")
            add(smooth*np.sin(np.pi*t/.9)**2*.07, cursor-.45, -.15)
        cursor += scene["duration"]
    for st in [1.2, 15.9, 24.9, 30.8, 39.9, 50.8, 55.4, 63.3, 75.3, 81.4]:
        t = np.arange(round(.9*SR))/SR
        add((np.sin(2*np.pi*880*t)+.25*np.sin(2*np.pi*1320*t))*np.exp(-t*7)*.026, st, .25)
    envelope = np.ones(n, np.float32)
    envelope[:SR*3] = np.linspace(0,1,SR*3)
    envelope[-SR*4:] = np.linspace(1,0,SR*4)
    music *= envelope[:,None]
    peak = np.max(np.abs(music))
    music *= .65 / max(.65, peak)
    wav_write(WORK / "original-score.wav", music, 2)
    run("-i", WORK / "original-score.wav", "-af", "loudnorm=I=-27:TP=-3:LRA=10", "-ar", SR, OUT / "lumo-original-score.wav")


def mix():
    run("-i", WORK / "narration.wav", "-i", OUT / "lumo-original-score.wav", "-filter_complex", "[0:a]asplit=2[v][sc];[1:a][sc]sidechaincompress=threshold=0.025:ratio=5:attack=12:release=260[m];[v][m]amix=inputs=2:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=9[a]", "-map", "[a]", "-ar", SR, "-c:a", "aac", "-b:a", "256k", OUT / "soundtrack.m4a")


if __name__ == "__main__":
    asyncio.run(prepare_voice())
    prepare_music()
    mix()
    print("Audio and captions ready.", flush=True)
