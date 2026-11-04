# Explainer video

`index.html` draws any frame from a timestamp: `window.seek(seconds)`. Open it in a browser to preview.

```sh
npm install
CHROME=/path/to/chrome node render.mjs                       # writes ../t3-watch-explainer.mp4
CHROME=/path/to/chrome node render.mjs --frames 15,22.5,77   # stills in ./stills, for checking
```

Needs ffmpeg and a Chromium build. Silent, 1920×1080, 30 fps. Screens are real screenshots from demo mode (`docs/screenshots/`). Fonts are Inter and JetBrains Mono (SIL Open Font License).

## How it was chosen

```
SKILLS
  Checked: motion-graphics (3d83d98), lemo-opuscar (bebbbe1), awesome-claude-video-skills (68919a0)
  Request: 1920x1080, length set by content (under Twitter's 2:20), no footage, product explainer, dark, silent with on-screen text
  Chosen: lemo-opuscar dark-keynote - the look; suits a dark watch UI and developer tools
          motion-graphics explainer-default - the structure and the seek(t) frame contract
  Considered, not used: explainer-high-energy, explainer-engaging - too short to explain install and safety
                        sound-effects - the owner chose a silent video
                        living-screencast - needs rebuilt UI; real screenshots are more honest here
  Brief overrides: real screenshots instead of rebuilt UI; on-screen text instead of a music bed
  Defaults changed: none
```
