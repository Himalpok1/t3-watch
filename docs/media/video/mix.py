#!/usr/bin/env python3
"""Mixes narration, sound effects and music into work/mix.wav at -16 LUFS, voice first.
Usage: mix.py <sfx kit folder> <music file>. Sound files stay out of the repo."""
import json, pathlib, re, subprocess, sys

HERE = pathlib.Path(__file__).parent
WORK = HERE / "work"
KIT, MUSIC = pathlib.Path(sys.argv[1]), sys.argv[2]
timing = json.load(open(WORK / "timing.json"))
TOTAL, warp = timing["duration"], timing["warp"]


def real(scene):
    for (r0, s0), (r1, s1) in zip(warp, warp[1:]):
        if s0 <= scene <= s1:
            return r0 + (r1 - r0) * (scene - s0) / (s1 - s0)
    return TOTAL


# Finger taps land on the frame the page shows them, ~0.3 s before the next screen.
TAPS = [19, 24.6, 28.2, 42.4, 50.2, 57.4, 59.8, 62.2, 64.4, 69]
CUES = [(s - 0.3, "click", -15) for s in TAPS]
CUES += [(s - 0.05, "whoosh", -30) for s in (12, 31, 38, 46, 55, 66, 72, 81, 87.5, 101, 112)]
CUES += [(7.05, "impact", -20), (127.05, "impact", -22)]
CUES += [(72.5 + i * 0.55, "pop", -24) for i in range(4)]
CUES += [(101.7 + i * 0.9, "tick", -22) for i in range(4)] + [(105.6, "pop", -22)]
CUES += [(s, "tick", -24) for s in (112.6, 113.8, 116.07, 118.76, 121.03)]
CUES += [(89.0, "tick", -18), (92.1, "pop", -22)]


def loudness(path, chain=None):
    command = ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path)]
    if chain:
        command += ["-af", chain]
    command += ["-af" if not chain else "-filter:a", "ebur128=peak=true"] if not chain else []
    command += ["-f", "null", "-"]
    output = subprocess.run(command, capture_output=True, text=True).stderr
    block = output[output.rfind("Summary:"):]
    return float(re.search(r"I:\s+(-?[\d.]+) LUFS", block).group(1)), float(re.search(r"Peak:\s+(-?[\d.]+) dBFS", block).group(1))


vo_lufs, _ = loudness(WORK / "vo.wav")
music_lufs, _ = loudness(MUSIC)
VOICE_TARGET, BED_TARGET = -17.0, -26.0
inputs = ["-i", str(WORK / "vo.wav"), "-i", MUSIC]
parts = [
    f"[0:a]aformat=channel_layouts=mono,highpass=f=70,acompressor=threshold=-26dB:ratio=3:attack=6:release=140:makeup=4,volume={VOICE_TARGET - vo_lufs:.2f}dB,asplit=2[voicemono][key]",
    "[voicemono]aformat=channel_layouts=stereo[voice]",
    f"[1:a]aresample=48000,atrim=0:{TOTAL},asetpts=N/SR/TB,volume={BED_TARGET - music_lufs:.2f}dB,afade=t=in:d=1.2,afade=t=out:st={TOTAL - 3.2:.2f}:d=3.2[bed]",
    # Music drops 8 to 12 dB under speech and comes back between lines.
    "[bed]asplit=2[bedin][bedraw]",
    "[bedin][key]sidechaincompress=threshold=0.03:ratio=3:attack=25:release=420:makeup=1,asplit=2[ducked][duckedcopy]",
]
labels = ["[voice]", "[ducked]"]
for n, (scene, sound, gain) in enumerate(CUES):
    inputs += ["-i", str(KIT / f"{sound}.ogg")]
    ms = int(max(0, real(scene)) * 1000)
    parts.append(f"[{n + 2}:a]aresample=48000,aformat=channel_layouts=stereo,volume={gain}dB,adelay={ms}:all=1[s{n}]")
    labels.append(f"[s{n}]")
parts.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:duration=longest,aformat=channel_layouts=stereo,atrim=0:{TOTAL}[out]")
stage = WORK / "mix-stage.wav"
subprocess.check_call(["ffmpeg", "-y", "-loglevel", "error", *inputs, "-filter_complex", ";".join(parts), "-map", "[out]", "-ar", "48000", "-c:a", "pcm_s24le", str(stage), "-map", "[bedraw]", str(WORK / "bed-raw.wav"), "-map", "[duckedcopy]", str(WORK / "bed-ducked.wav")])
# Limiting at 4x the sample rate catches the peaks between samples, with room for AAC to overshoot. It costs a little loudness,
# so step the gain until it lands on target.
gain, final = -16.0 - loudness(stage)[0], None
for _ in range(5):
    subprocess.check_call(["ffmpeg", "-y", "-loglevel", "error", "-i", str(stage), "-af", f"volume={gain:.2f}dB,aresample=192000,alimiter=limit=0.52:level=false:attack=5:release=80,aresample=48000", "-ar", "48000", "-c:a", "pcm_s24le", str(WORK / "mix.wav")])
    final = loudness(WORK / "mix.wav")
    if abs(final[0] + 16.0) <= 0.2:
        break
    gain += -16.0 - final[0]
print("gain", round(gain, 2), "final LUFS, true peak", final)


def mean(path, start):
    output = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(start), "-t", "1.5", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
    return float(re.search(r"mean_volume: (-?[\d.]+)", output).group(1))


drops = [round(mean(WORK / "bed-raw.wav", s + 1.5) - mean(WORK / "bed-ducked.wav", s + 1.5), 1) for _, s in timing["placed"]]
print("music drop under speech, dB, by chapter:", drops)
