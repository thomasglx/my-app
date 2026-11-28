"""Transcribe one call recording on the Mac (French or English, detected automatically). Nothing leaves the Mac here.
Usage: transcribe.py <in.wav 16 kHz mono> <out.json>   → {"language", "text"} with [mm:ss] marks every ~30 s."""
import json, sys, wave, os

wav, out = sys.argv[1], sys.argv[2]


def stamp(t): return f"[{int(t // 60):02d}:{int(t % 60):02d}]"


def lines(segs):
    out, last = [], -999
    for start, text in segs:
        text = text.strip()
        if not text: continue
        if start - last >= 30: out.append("\n" + stamp(start) + " " + text); last = start
        else: out.append(" " + text)
    return "".join(out).strip()


try:
    import numpy as np, mlx_whisper                    # Apple Silicon, fast
    with wave.open(wav) as w:
        audio = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768.0
    r = mlx_whisper.transcribe(audio, path_or_hf_repo="mlx-community/whisper-large-v3-turbo", condition_on_previous_text=False)
    res = {"language": r.get("language"), "text": lines((s["start"], s["text"]) for s in r.get("segments", []))}
except ImportError:
    from faster_whisper import WhisperModel           # fallback, CPU
    model = WhisperModel("large-v3-turbo", device="cpu", compute_type="int8")
    segs, info = model.transcribe(wav, vad_filter=True, condition_on_previous_text=False)
    res = {"language": info.language, "text": lines((s.start, s.text) for s in segs)}

tmp = out + ".tmp"
json.dump(res, open(tmp, "w"), ensure_ascii=False)
os.replace(tmp, out)
print("ok", res["language"], len(res["text"]), "chars")
