# Explainer video

`index.html` draws any frame from a timestamp: `window.seek(seconds)`. Open it in a browser to preview it, silently, on the narration's timing.

The film is 1920×1080 at 30 fps, narrated. Screens are real screenshots from demo mode (`docs/screenshots/`).

## Rebuilding it

Audio isn't in this repo, so a full rebuild needs your own copies. Text and timing changes start at step 1, which only re-voices chapters whose text changed.

```sh
npm install
ELEVENLABS_API_KEY=… python3 voiceover.py   # 1. narration.json to work/, one file per chapter
python3 build_timing.py                     # 2. lines the animation up with the words (vo-timing.js)
python3 mix.py <sfx-folder> <music-file>    # 3. work/mix.wav: click, whoosh, impact, pop and tick .ogg files
CHROME=/path/to/chrome node render.mjs      # 4. ../t3-watch-explainer.mp4
```

Add `--frames 15,22.5,77` to `render.mjs` for stills in `./stills`. It needs ffmpeg and a Chromium build. Without `work/mix.wav`, the render comes out silent.

## Credits

- **Narration:** ElevenLabs, "Bella - Professional, Bright, Warm".
- **Music:** "Your Breath" by Eugenio Mininni, [Mixkit](https://mixkit.co/free-stock-music/) #634, under the [Mixkit Stock Music Free License](https://mixkit.co/license/#musicFree). No credit is required.
- **Sound effects**, all CC0, from Freesound:
  - ["Classic Click"](https://freesound.org/people/adh.dreaming/sounds/671105/) by adh.dreaming
  - ["Whoosh"](https://freesound.org/people/qubodup/sounds/60013/) by qubodup
  - ["soft_impact3"](https://freesound.org/people/peoplearehappy/sounds/841274/) by peoplearehappy
  - ["POP SFX Neutral"](https://freesound.org/people/ethernel0/sounds/776016/) by ethernel0
  - ["Click / Tick"](https://freesound.org/people/Squirrel_404/sounds/683048/) by Squirrel_404
- **Fonts:** Inter and JetBrains Mono, under the SIL Open Font License.

The repository's MIT license doesn't cover the narration or music in the MP4. Mixkit doesn't allow using its music on its own, remixing it, or registering it with a rights service, so don't extract the track.

## How it was chosen

```
SKILLS
  Checked: motion-graphics (3d83d98), lemo-opuscar (bebbbe1), awesome-claude-video-skills (68919a0)
  Request: 1920x1080, length set by content (under Twitter's 2:20), no footage, product explainer, dark, voiceover and music
  Chosen: lemo-opuscar dark-keynote - the look; suits a dark watch UI and developer tools
          motion-graphics explainer-default - the structure and the seek(t) frame contract
          motion-graphics sound-effects - the sound kit, the -16 LUFS target and the ducking range
  Considered, not used: explainer-high-energy, explainer-engaging - too short to explain install and safety
                        living-screencast - needs rebuilt UI; real screenshots are more honest here
  Brief overrides: real screenshots instead of rebuilt UI. sound_pass.py has no voice track, so mix.py does the mix.
                   Cuts land on spoken words rather than music beats, so there's no beat grid.
  Defaults changed: none
```
