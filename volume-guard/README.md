# Volume Guard (Chrome extension)

Automatically turns down sudden loud audio in a tab — like an ad that's much louder
than the video you were watching — and eases the volume back once it's over.

## Install (unpacked)

1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and pick this `volume-guard` folder.
3. Pin the extension (puzzle icon → pin) so the icon is easy to reach.

Requires Chrome 116 or newer.

## Use

1. Go to the tab with the video/stream.
2. Click the Volume Guard icon → **Guard this tab**.
3. The badge shows `ON`, or how much the volume is turned down right now (e.g. `-9`).

The first few seconds are used to learn what "normal" sounds like for that tab. If
you started guarding during an ad, hit **Relearn** once the real content is playing.

Chrome shows its usual "this tab is being shared" indicator while a tab is guarded —
that's the tab-capture API the extension uses to hear the audio. Nothing is recorded
or sent anywhere; everything happens locally.

### Settings

| Setting | What it does |
| --- | --- |
| Sensitivity | How many dB above normal the audio must jump before it's turned down (lower = more aggressive). |
| Max turn-down | The most the volume will ever be reduced. |
| Recovery time | How gently the volume comes back after a spike. |
| Safety limiter | A fast limiter that catches the very first instant of a spike, before the leveler reacts. |
| Leveling enabled | Pause leveling without stopping the capture. |

## How it works

- `background.js` (service worker) gets a tab-capture stream ID when you click
  **Guard this tab** and hands it to an offscreen document.
- `offscreen.js` / `pipeline.js` play the tab's audio back through Web Audio:
  `tab audio → gain → limiter → speakers`, with a side branch that measures loudness
  (RMS with a rough K-weighting filter, about every 50 ms).
- `leveler.js` keeps a slow-moving **baseline** of normal loudness. When the audio goes
  more than *Sensitivity* dB above it, the gain is cut fast (~60 ms) to hold the output
  near baseline + Sensitivity, then released slowly. The baseline barely moves during a
  spike, so a long loud ad doesn't become the new "normal". It also ignores silence.

## Tests

```sh
npm test   # unit tests for the leveling logic (Node 18+)
```
