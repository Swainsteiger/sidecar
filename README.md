# Sidecar

A desk display for a **Spotify Car Thing**, fed by a Windows PC over USB. The Car Thing shows PC
stats, media controls, network, Claude Code usage, Steam (with live game FPS), Discord voice and
chat, weather and shortcuts, and its knob and buttons control everything.

No DeskThing needed: the Car Thing (running Thing Labs OS with adb root) loads its screen from a
small server on the PC through `adb reverse`.

## Pages

| Page | What it shows |
|---|---|
| Home | Clock, Claude tokens today, weather, network, now playing, CPU/GPU/RAM |
| PC | CPU, GPU, RAM, VRAM gauges, last-minute chart, GPU temp, disk, network |
| Claude | Claude Code tokens and messages, limits, alerts when Claude needs you |
| Weather | Now, hourly and daily (Open-Meteo, no key) |
| Media | Now playing with cover art, transport, volume, mic mute |
| Network | Ping, live up/down rates, speed test |
| Shortcuts | Tiles for lock, mic, media, volume, brightness, apps |
| Steam | Recent games (tap to launch); while playing: FPS, 1% low, ping, game CPU/RAM |
| Discord | Your voice channel, who is talking, per-person volume, bots, channel chat |
| GitHub | Contribution calendar, streaks, commits/PRs/reviews split, top repos (needs a token) |
| Calendar | Upcoming events from secret iCal links (can be hidden) |

## Controls on the Car Thing

- **Knob:** turn to change page; press to step into the page, then turn to move and press to act.
- **Hold the knob** (0.6 s) or tap the Home clock: screen brightness.
- **Top buttons 1-4:** jump to the pages chosen in settings. **Round button:** PC mic mute.
- **Back button:** out of a page, then to Home. Swipe sideways to change page.

The right edge of every page is kept clear, because the knob covers part of the screen.

## Setup

Needs Windows 10/11, Node.js 24 (runs the TypeScript directly), and a Car Thing with Thing Labs
OS and adb root.

```powershell
npm install
npm run build
powershell -ExecutionPolicy Bypass -File scripts\get-tools.ps1
npm start
```

Then open http://127.0.0.1:8891/settings, set your city and anything else you want, and press
**Install on the Car Thing**. That backs up the Car Thing's current screen to
`/var/sidecar-backup/webapp` and replaces it with a small loader that opens Sidecar whenever the
PC is reachable.

To start Sidecar at sign-in, hidden and with admin rights (needed for game FPS), run once as admin:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1
```

`-Stop` stops it until the next sign-in; `-Uninstall` removes it.

### Discord

Discord's local connection needs your own Discord application: create one at
discord.com/developers/applications, add `http://localhost` as an OAuth2 redirect, paste its
Client ID and Client Secret into settings, then press **Connect** and approve in Discord.

## Things learned the hard way

The Car Thing's adbd crashes, taking its whole USB link down, when two adb versions talk to it,
when commands arrive during boot, when commands come in quick bursts, and on `adb reverse --list`.
Sidecar therefore uses one adb (in `bin/`), waits briefly after the device appears, queues adb
commands 1.5 s apart, and installs a small watchdog on the device
(`device/adbd-watchdog.sh`, run by supervisord) that restarts adbd and rebinds USB if it dies.

## Privacy

- The server listens on 127.0.0.1 only and accepts changes only from its own pages.
- Tokens and secrets (GitHub, Discord, calendar links) stay in `~/.sidecar` and are never logged or
  sent to the Car Thing; the settings page only learns whether they are set.
- Claude Code usage is read from local logs: token counts, models and times, never message text.
- The Car Thing can only ask for a shortcut by number; it never sends commands to run.

## Layout

```
companion/   the PC server (Node, TypeScript): data sources, adb link, settings page
  win/       PowerShell helper for audio and media (Windows APIs)
ui/          the Car Thing screen (built with Vite for its Chromium 69)
shared/      types shared by both
device/      the loader page and adbd watchdog installed on the Car Thing
scripts/     startup task, hidden launcher, tool download, Claude Code status line
tools/       cdp.ts: screenshots and debugging of the Car Thing's browser
test/        node --test
```
