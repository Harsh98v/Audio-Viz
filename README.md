# Audio-Viz

A multi-screen audio visualizer. One desktop leader listens to the music, finds the beat and keeps
the master clock. Phones, TVs and laptops join as followers and draw scenes in step with each other.
Only beat data crosses the network, never audio.

## What is here

`prototype/` is a browser sync prototype. It answers one question early: can plain browsers on
ordinary Wi-Fi stay within 16 ms of each other? It has no dependencies beyond Node 18 or newer.

```
prototype/
  server.js              master clock, clock pings, relays the leader's schedule (Node, no packages)
  public/
    leader.html/.js      audio source, beat tracking, dashboard of connected screens
    follower.html/.js    clock sync, scheduled rendering, per-screen display delay
    clock.js             NTP-style clock estimate (best of 10 pings, slewed corrections)
    beat.js              beat tracker (onset envelope, autocorrelation tempo, phase lock)
    beat-worklet.js      audio-thread energy analysis
    features.js          live bass / mid / treble levels, and the screens' playback buffer
    qr.js                QR code encoder for the join link (written for this project)
    scenes.js            scenes as pure functions of (clock, beat grid, levels)
```

## Run it

```
cd prototype
node server.js
```

1. On the same computer, open `http://localhost:5180/leader` in Chrome or Edge.
2. The leader page shows a QR code and the join address, for example
   `http://192.168.1.20:5180/follower`. Scan it or type it on each phone, TV or laptop on the
   same Wi-Fi and tap **Join full screen**.
3. Press **Start** with the test metronome. Switch the scene to **Sync test**.
4. Take one photo with two or more screens in the shot. Each screen shows the master clock in
   milliseconds; the difference between the numbers is the skew you would see.

Windows asks whether Node may use the network the first time. Allow it on private networks, or
phones cannot connect.

The default port is 5180. If something else uses it, the server says so and exits. Pick another
port with `$env:PORT=5181; node server.js` in PowerShell or `set PORT=5181 && node server.js` in cmd.

### Audio sources

- **Test metronome**: exact beats, no detection. Best for measuring sync.
- **System audio**: Chrome or Edge share dialog. Pick *Entire screen* and tick *Share system audio*.
- **Audio file**: plays a local file and tracks it.
- **Microphone**: listens to the room.

## How sync works

- The server's monotonic clock is the master clock. Every page pings `/time` and keeps the offset
  from the ping with the shortest round trip; half that round trip bounds the error.
- The leader sends a *beat grid* (time of one beat, period, beat number) in master-clock time,
  not "beat now" messages. Each screen computes the beat phase from its own copy of the clock, so
  network jitter does not move the visuals.
- Every change carries an `at` time 250 ms ahead, so all screens switch scene or tempo on the
  same instant.
- Bass, mid and treble levels go out about 30 times a second, stamped with master-clock time.
  Screens play them 60 ms behind, from a small buffer, so Wi-Fi jitter does not cause stutter.
  Beats are predicted and have no such lag; level-driven motion lags the music by about 60 ms.
- Each screen draws for the moment its frame will appear (one frame ahead), plus a manual
  **display delay** for TVs and other slow displays.

## Guesses to check

These are marked in the code with `GUESS` or noted here; the sync test will tell us which are wrong.

- One frame of compositor delay on followers. Real delay varies by browser and device.
- The leader's audio-to-clock mapping uses `getOutputTimestamp()`. With system audio capture the
  true latency is unknown, so there is an **Audio latency** slider on the leader.
- The beat tracker is a simple first version. On fast music (about 170 BPM and up) it locks to
  half tempo. It has no song-section detection yet.
- Frame timing alone is a limit: at 60 Hz each screen can be up to one refresh (16.7 ms) apart even
  with perfect clocks. Under 16 ms will mean aligning frames, not just clocks.
- A 60 ms level buffer is enough for home Wi-Fi. The analyser window adds about 20 ms more.
- Plain HTTP, so phones cannot use the Screen Wake Lock API. Keep screens awake by hand for now.

## License

MIT. See [LICENSE](LICENSE).
