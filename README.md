<p align="center">
  <img src="docs/media/icon-round.png" width="128" alt="T3 Watch icon: a terminal prompt meeting a check mark">
</p>

<h1 align="center">T3 Watch</h1>

<p align="center">
  <b>T3 Code on your wrist.</b> See your threads, approve commands, answer questions and start work from an Apple Watch.
</p>

<p align="center">
  <a href="docs/media/t3-watch-explainer.mp4"><img src="docs/media/preview.gif" width="640" alt="T3 Watch approving a command, from the explainer video"></a><br>
  <a href="docs/media/t3-watch-explainer.mp4"><b>▶ Watch the full explainer, with narration</b></a>
</p>

> **Unofficial.** A community project, not affiliated with or endorsed by [T3 Code](https://github.com/pingdotgg/t3code), Ping or Apple.
> It's self-hosted and isn't on the App Store, so you build it yourself. See [what you need](#what-you-need).

## What it does

Your agents keep working when you walk away, and then they stop to ask you something. T3 Watch lets you answer without going back to your desk.

| | | |
|:---:|:---:|:---:|
| <img src="docs/screenshots/threads.png" width="230" alt="Thread list"><br>**See every thread** | <img src="docs/screenshots/approval.png" width="230" alt="Approval showing a command"><br>**Approve commands** | <img src="docs/screenshots/question.png" width="230" alt="A question with options"><br>**Answer questions** |
| <img src="docs/screenshots/reply-review.png" width="230" alt="A reply read back before sending"><br>**Reply by voice** | <img src="docs/screenshots/usage.png" width="230" alt="Usage limits"><br>**Check your limits** | <img src="docs/screenshots/complication.png" width="230" alt="Watch face complication"><br>**Glance at your watch face** |

- **Threads:** what needs you, what's running, what failed, across your projects.
- **Approvals:** read the exact command or file change, then approve or decline, from the app or the notification.
- **Questions:** pick from an agent's options, check your answers, and send.
- **Replies and new threads:** speak, scribble or type. Every prompt is read back before it's sent.
- **Projects:** add a new folder, an existing folder, or a GitHub repository to clone.
- **Control:** stop a run and its subtasks, switch model or provider, and change a thread's access.
- **Usage:** see how much of each provider's limits you've used, and when they reset.
- **Complication:** a count of what needs you, in any watch face slot and the Smart Stack.
- **Several machines:** merge threads from more than one T3 server.

Some things stay on the phone on purpose, including always-allow grants, multi-select and typed answers, and attachments.

## How it works

```
Apple Watch ──HTTPS + push── helper (your machine) ──WebSocket── T3 Code server
```

T3 clients need a WebSocket to send commands, and [watchOS blocks them for normal apps](https://developer.apple.com/documentation/technotes/tn3135-low-level-networking-on-watchos). The helper is a small Node service beside T3 Code that holds that connection and offers the watch a short list of fixed HTTPS routes.

## Before you install: read this

**A paired watch's token is close to shell access on your machine.** It can start threads and message agents, and full-access agents act without asking. The helper also has to be reachable from the internet, because a watch can't join a VPN.

The helper is built with that in mind: strangers can reach only a health check and the pairing route, and there are no terminal or file-content routes. [SECURITY.md](SECURITY.md) has what's enforced and the known limitations, including that Apple's push service sees notification text. Please read it first.

## What you need

| | |
|---|---|
| **T3 Code** | Running on the machine that will host the helper |
| **Node 22+** | For the helper, on that same machine (Linux or macOS) |
| **A Mac with Xcode** | To build the app. Tested with Xcode 27.1 |
| **Apple Watch on watchOS 26+** | With [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) on |
| **A paid Apple Developer account** | The app uses push notifications, which free accounts can't sign. The simulator needs no account |
| **A public HTTPS route** | To the helper. These steps use [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) |

## Install

### 1. Set up the helper

On the machine running T3 Code:

```sh
git clone https://github.com/Himalpok1/t3-watch.git
cd t3-watch/helper
npm install
npm test
```

### 2. Give it a T3 token

The token is limited to the scopes the helper needs. Folder browsing needs `filesystem:read`, and cloning needs `source-control:write`.

```sh
mkdir -p ~/.config/t3-watch-helper
(umask 077; ~/.t3/bin/t3 auth session issue \
  --scope orchestration:read --scope orchestration:operate \
  --scope filesystem:read --scope source-control:write \
  --label "Apple Watch helper" --subject t3-watch-helper --ttl 365d --token-only \
  > ~/.config/t3-watch-helper/t3-token)
```

### 3. Start it, and give it an HTTPS route

```sh
npm start
```

In another terminal, publish the helper. Funnel only allows certain ports, and 10000 is one of them:

```sh
tailscale funnel --bg --https=10000 http://127.0.0.1:8787
```

Note the `https://…ts.net:10000` address. To keep the helper running after you log out, use the [example systemd service](deploy/t3-watch-helper.service).

### 4. Turn on notifications (recommended)

Without this everything still works, but the watch only updates when you open the app.

1. At [developer.apple.com](https://developer.apple.com/account/resources/authkeys/list), create a key with **Apple Push Notifications service** enabled. Save the `.p8` file to `~/.config/t3-watch-helper/apns.p8`.
2. Copy [`deploy/helper.env.example`](deploy/helper.env.example) to `~/.config/t3-watch-helper/env`, and fill in the `APNS_` values.
3. Export those values into your shell, or let the systemd service load the file, then restart the helper. Its log says `push disabled` if they're missing.

### 5. Build the watch app

On your Mac:

```sh
cp watch/Config.local.xcconfig.example watch/Config.local.xcconfig
```

Edit that file with your helper's address, a bundle ID you control, and your Team ID. It's gitignored. Then open `watch/T3Watch.xcodeproj`, choose your watch as the destination, and press **Run**.

> Pair the watch first in Xcode's device window. Installing from Xcode's window is the reliable route: `xcodebuild` over SSH usually can't sign because the keychain is locked, and a debugger attaching over Wi-Fi can leave the app stuck on a spinner, so the scheme launches without one.

### 6. Pair

In the `helper` folder:

```sh
npm run pair
```

Type the 6-digit code on your watch. It lasts 5 minutes and is cancelled after 5 wrong tries.

### If a watch is lost

```sh
npx tsx src/main.ts revoke-all
```

This applies immediately and logs out every paired watch.

## Try it without a watch

Demo mode runs the real HTTP server over fake data, with no T3 server or agents involved. On a Mac with Xcode and Node 22+:

```sh
cd helper && npm install && npx tsx src/demo.ts   # prints a pairing code
```

Then open `watch/T3Watch.xcodeproj` and run it on a watchOS simulator. A fresh clone already points at this helper. All the screenshots here come from this mode.

## Configuration

**Helper environment**

| Variable | Default | |
|---|---|---|
| `T3_SERVER_URL` | `http://127.0.0.1:3773` | The local T3 server |
| `T3_WATCH_PORT` | `8787` | The helper's loopback port |
| `T3_WATCH_DATA_DIR` | `~/.config/t3-watch-helper` | Where its files live |
| `T3_TOKEN` | Read from `t3-token` | Overrides the token file |
| `APNS_KEY_PATH`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | Unset | Turn on push when all four are set |
| `APNS_PRODUCTION` | Unset | Set to `1` for TestFlight or App Store builds |

**Other T3 servers.** List them in `~/.config/t3-watch-helper/t3-servers.json`, with a token issued on that machine (same scopes as above) in a file beside it, then restart the helper. Use HTTPS or an encrypted link such as a tailnet, because this token is sent to that address:

```json
[{ "id": "desktop", "label": "Desktop", "baseUrl": "http://desktop.your-tailnet.ts.net:3773", "tokenFile": "desktop-token" }]
```

Threads from every server are merged, and each action goes to the server its thread or project is on. A server that's offline is noted on the watch and doesn't hide the others.

## Good to know

- New threads follow T3's default access mode, shown with a one-tap switch before starting. A run in progress keeps the access it started with, so stop it to end that access now.
- Threads whose project defaults to worktrees are refused, because starting one needs a base branch the watch can't choose.
- The complication refreshes about every 15 minutes, and the helper pushes reloads when counts change. Apple budgets those pushes, so a change can take longer to appear. After an hour without a refresh, it shows "?" rather than a count it can't vouch for.
- Opening Usage asks T3 for a new reading, at most every 5 minutes.
- T3's real data differs from what its contracts suggest in places. Test helper changes against a real server as well as `helper/src/demo.ts`.

**Not built yet:** a "T3 offline" alert, and attachments.

## Development

```
helper/          Node service (TypeScript, run with tsx, no runtime dependencies)
watch/           SwiftUI app, complication and UI tests
scripts/         ui-test.sh: the UI test on a simulator, against demo mode
deploy/          Example systemd service and environment file
docs/media/      Icon source, and the explainer video and its source
```

```sh
cd helper && npm test    # helper tests
./scripts/ui-test.sh     # watch UI tests, on a Mac with Xcode and Node 22+
```

The simulator allows networking a real watch blocks, so only a real watch proves the networking. Issues and pull requests are welcome. For anything security-related, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) for the code and docs. The narration and music in the explainer video aren't covered by it. See the [video credits](docs/media/video/README.md#credits).
