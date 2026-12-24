+++
title = "Meeting notes with call audio"
description = "Capture both your mic and a call's audio on macOS with BlackHole, and let scribe write the notes."
weight = 1

[extra]
icon = "meeting-notes"
+++

[`scribe`](@/commands/scribe.md) records whatever input device you give it.
To get both sides of a video call, route the call's output into a virtual
device and record it together with your mic.

{{ <figure name="call-routing" caption="Two virtual devices: one so you hear the call, one so scribe does." /> }}

## 1. Install BlackHole

[BlackHole](https://github.com/ExistentialAudio/BlackHole) is a free virtual
audio driver.

```sh
brew install blackhole-2ch
```

## 2. Build the two devices

Open **Audio MIDI Setup** and add:

- a **Multi-Output Device** with your speakers (or headphones) and BlackHole.
  Use it as the call app's output, so you still hear the call.
- an **Aggregate Device** with your mic and BlackHole. This is what scribe
  records.

## 3. Find the aggregate device id

```sh
yappr devices
```

```text
0  MacBook Pro Microphone
1  BlackHole 2ch
2  Aggregate Device
```

## 4. Record

```sh
yappr scribe --device 2 --out standup.md --model qwen2.5:14b
```

Transcript lines appear in `standup.md` every 30 seconds. Press **Enter** when
the meeting ends; the summary (key points, decisions, action items) is
appended under `## Summary`.

To see who said what, turn on
[speaker labels](@/commands/scribe.md#speaker-labels).

Save the device so you can drop the flag next time:

```toml
# $XDG_CONFIG_HOME/yappr/config.toml (default ~/.config/yappr/config.toml)
[cli]
device = "2"
```

Device ids can change when you plug hardware in or out, so check
`yappr devices` if the recording is silent.
