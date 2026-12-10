# Audio-Viz

A multi-screen audio visualizer. One desktop **leader** captures system audio, finds the beat
(and later song sections) and keeps the master clock. Phones, TVs and laptops join as browser
**followers** by QR code and draw scenes on a schedule sent ahead of time, so every screen moves
together. Target: under 16 ms skew between screens. Only derived features (beat grid, levels)
cross the LAN, never audio.

## Working rules

- **Never run `git commit` or `git push`.** Edit files, then tell Harsh what changed and suggest
  a commit message. Harsh commits and pushes.
- Ask before installing global tools or changing anything outside this folder.
- Mark guesses in code with `GUESS:` and list them in the README.

## Decisions (from Harsh's study, 2026-12-10)

- License: MIT, "Copyright (c) 2026 Harsh Bardhan".
- No GPL code copied (for example Snapcast or Ableton Link). Ideas are fine; write our own code.
- No streaming-service APIs (Spotify terms). Track info, when needed, comes from the OS
  now-playing data.
- All scenes are written in-house.
- The final leader is a Tauri app. Windows first (WASAPI loopback), then macOS 14.2+
  (Core Audio taps). iOS is follower-only.

## Layout

```
prototype/            browser sync prototype, zero dependencies, Node 18+
  server.js           master clock (hrtime), /time pings, SSE relay, static files
  public/
    leader.*          audio source, beat tracking, levels, QR, screens dashboard
    follower.*        clock sync, scheduled rendering, display-delay slider
    clock.js          NTP-style offset: best of the last 30 pings (min RTT), slewed
    beat.js           onset envelope, autocorrelation tempo with metre check, phase lock
    beat-worklet.js   audio-thread energy per 256-sample hop
    features.js       bass/mid/treble levels; follower playback buffer (FEATURE_DELAY)
    qr.js             in-house QR encoder (byte mode, level M, versions 1-10)
    scenes.js         pulse, bands, chase, flash: pure functions of (clock, grid, levels)
```

## Run the prototype

```
cd prototype
node server.js
```

Open `http://localhost:5180/leader` in Chrome or Edge, then scan the QR code with a phone on
the same Wi-Fi. The default port is **5180** because Oracle's TNSLSNR service holds 8080 on
Harsh's PC. Use `PORT` to override it.

## How sync works

- The server's monotonic clock is the master clock. Pages ping `/time` and keep the offset
  from the shortest round trip. Half of that round trip bounds the error.
- The leader sends a **beat grid** (t0, period, index0) in master-clock time, not "beat now"
  events. Changes carry an `at` time 250 ms ahead so every screen switches at the same moment.
- Followers draw one frame ahead, plus a per-screen manual display delay.
- Levels stream at about 30 Hz and play 60 ms behind. Beat-driven motion is predicted and has
  no lag, so kicks come from the grid, never from levels.

## Test results so far (2026-12-10, Android phone on home Wi-Fi)

- Clock error bound: ±4 to ±9 ms (ping 8 to 16 ms). 60 fps, few missed frames.
- Display delay, judged by eye: the phone was about 15 ms behind the monitor (slider −15 ms).
  There's no camera or third device yet, so there's no measured skew.
- Skrillex "Bangarang" (110 BPM) was first read as 146 or 73 BPM, because it locked onto a
  3-3-2 bass pattern. Fixed with a metre check (support at 2 and 4 beats) and by ignoring
  half- or double-tempo flips once locked. It now holds at 110.1 to 110.2.
- Levels were stuck near full on loud masters. They're now relative to a ~3 s average.
- In Pulse, the kick felt late while it followed the delayed bass level. Fixed by driving the
  kick from the beat grid only. Harsh says it now looks right.
- A phone that locks and unlocks its screen picks up again without a reload.
- Headless tests: two followers in one browser agreed to within 0.1 to 0.3 ms.

## Known limits / guesses

- At 60 Hz, refresh alone can put screens up to 16.7 ms apart. Hitting the target means
  aligning frames, not just clocks.
- Audio-to-clock mapping for captured audio is approximate. The leader has an Audio latency
  slider for this.
- Half-time dubstep reads as half tempo (for example, 140 reads as 70). That's acceptable for now.
- Plain HTTP, so there's no Wake Lock on phones.

## Next steps

1. Song-section detection (build-up, drop, breakdown) so scenes can change at the drop.
2. The Tauri leader app on Windows with WASAPI loopback, replacing the browser share dialog.
