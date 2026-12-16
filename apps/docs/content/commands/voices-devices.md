+++
title = "voices & devices"
description = "List the TTS voices the server offers and the mic ids the CLI can record from."
weight = 6

[extra]
icon = "voices-devices"
example = "yappr voices"
usage = "yappr voices\nyappr devices"
+++

## voices

Lists the voice ids of the active TTS engine, one per line. `*` marks the
default voice. Needs the server.

```text
$ yappr voices
af_aoede *
af_heart
af_sky
am_adam
…
```

The list depends on the engine: Kokoro has its own voices, Qwen3-TTS
CustomVoice has preset speakers, and the Qwen3-TTS Base checkpoint reports
only `default`.

## devices

Lists audio input devices as `<id>  <name>`. Pass the id to `--device` on
`transcribe`, `voice` and `scribe`, or set `device` in the `[cli]` table.

```text
$ yappr devices
0  MacBook Pro Microphone
1  Aggregate Device
```
