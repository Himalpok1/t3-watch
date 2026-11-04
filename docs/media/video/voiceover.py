#!/usr/bin/env python3
"""Generates narration.json with ElevenLabs into work/, one file per chapter. Skips chapters whose
text hasn't changed. Needs ELEVENLABS_API_KEY in the environment. The audio itself isn't committed."""
import base64, hashlib, json, os, pathlib, sys, urllib.request

HERE = pathlib.Path(__file__).parent
WORK = HERE / "work"
WORK.mkdir(exist_ok=True)
spec = json.load(open(HERE / "narration.json"))
key = os.environ["ELEVENLABS_API_KEY"]
chapters = spec["chapters"]
spent = 0
for i, chapter in enumerate(chapters):
    digest = hashlib.sha256(chapter["text"].encode()).hexdigest()[:12]
    out = WORK / f"{chapter['id']}-{digest}.json"
    if out.exists():
        continue
    body = {
        "text": chapter["text"],
        "model_id": spec["voice"]["model"],
        "voice_settings": {"stability": 0.5, "similarity_boost": 0.75, "style": 0.0, "use_speaker_boost": True},
        "previous_text": chapters[i - 1]["text"] if i else None,
        "next_text": chapters[i + 1]["text"] if i + 1 < len(chapters) else None,
    }
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{spec['voice']['id']}/with-timestamps?output_format=mp3_44100_192"
    request = urllib.request.Request(url, json.dumps(body).encode(), {"xi-api-key": key, "content-type": "application/json"})
    try:
        result = json.load(urllib.request.urlopen(request, timeout=180))
    except urllib.error.HTTPError as error:
        sys.exit(f"{chapter['id']}: HTTP {error.code}: {error.read()[:300].decode('utf8', 'replace')}")
    (WORK / f"{chapter['id']}-{digest}.mp3").write_bytes(base64.b64decode(result["audio_base64"]))
    out.write_text(json.dumps(result["alignment"]))
    spent += len(chapter["text"])
    print(chapter["id"], "ok")
print("characters this run:", spent, "of", sum(len(c["text"]) for c in chapters))
