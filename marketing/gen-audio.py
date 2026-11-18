# Generates narration wav per scene with SAPI TTS (Huihui zh-CN) + measures durations, writes JSON.
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "audio"
OUT.mkdir(exist_ok=True)

FFMPEG = Path(os.environ["FFMPEG"]) if os.environ.get("FFMPEG") else None

LINES = [
    ("s01", "开理发店，最怕的不是没客人。"),
    ("s02", "是账本说不清。"),
    ("s03", "谁充了多少钱，还剩多少，"),
    ("s04", "员工一离职，全都说不清了。"),
    ("s05", "试试青禾，把会员的每一笔，都算得清清楚楚。"),
    ("s06", "顾客充值，本金和赠送分开记。"),
    ("s07", "充五百送一百，就是五百加一百，一分都不混。"),
    ("s08", "每次消费，按批次顺序扣，账目清清楚楚。"),
    ("s09", "用了多少、还剩多少，顾客自己手机上随时能看。"),
    ("s10", "现金次卡，用一次划一次。"),
    ("s11", "哪一次没用，笔笔有记录，不记糊涂账。"),
    ("s12", "顾客要走？买卡前，退款规则就说清楚了。"),
    ("s13", "该退多少退多少，每一笔都留依据。"),
    ("s14", "每天打烊，日结一拉。"),
    ("s15", "收了多少、退了多少、送了多少，一目了然。"),
    ("s16", "会员的钱，笔笔守恒。"),
    ("s17", "店里的账，天天清楚。"),
    ("s18", "青禾会员平台，不抽流水，一年六百九十九。"),
    ("s19", "扫码联系，先看演示再决定。"),
]

PS1 = r'''
$ErrorActionPreference='Stop'
$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice('Microsoft Huihui Desktop')
$synth.Rate = -2
$synth.SetOutputToWaveFile($args[0])
$synth.Speak($args[1])
$synth.Dispose()
'''


def speak(text: str, dest: Path) -> None:
    script = ROOT / "tts.ps1"
    script.write_text(PS1, encoding="utf-8-sig")
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
         "-File", str(script), str(dest), text],
        check=True, capture_output=True,
    )


def duration(f: Path) -> float:
    assert FFMPEG, "FFMPEG env not set"
    p = subprocess.run(
        [str(FFMPEG), "-hide_banner", "-i", str(f)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", p.stderr)
    h, mnt, s = m.groups()
    return int(h) * 3600 + int(mnt) * 60 + float(s)


meta = {}
for sid, text in LINES:
    wav = OUT / f"{sid}.wav"
    speak(text, wav)
    d = duration(wav)
    meta[sid] = {"text": text, "dur": round(d, 3)}
    print(f"{sid}: {d:.2f}s  {text}")

(ROOT / "narration.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
print("TOTAL", round(sum(v["dur"] for v in meta.values()), 2))
