+++
title = "speak"
description = "Synthesize text with the server's TTS engine and play it."
weight = 1

[extra]
icon = "speak"
example = "bun run speak -- \"Hello\" --voice af_sky"
usage = "bun run speak -- \"text\" [--voice <id>] [--speed <n>]"
+++

`speak` sends text to `POST /synthesize` and plays the WAV that comes back.
It needs the [server](@/server/running.md) running.

```sh
bun run speak -- "Hello from your terminal." --voice af_sky --speed 1.1
yappr chat "Tell me a joke" | yappr speak    # reads piped stdin when no text is given
```

## Flags

| Flag            | Meaning                                                              |
| :-------------- | :------------------------------------------------------------------- |
| `-v, --voice`   | Voice id. Run [`voices`](@/commands/voices-devices.md) for the list. Unknown ids fall back to the default voice. |
| `-s, --speed`   | Speaking-rate multiplier (`1.0` is normal). Qwen3-TTS ignores it.    |

Both default to the `[cli]` table in [config.toml](@/configuration.md).

## Playback

macOS plays through `afplay`. Linux plays through `aplay` (`alsa-utils`).
Recording uses `ffmpeg` on both.
