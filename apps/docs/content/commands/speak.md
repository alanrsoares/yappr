+++
title = "speak"
description = "Synthesize text with the server's TTS engine and play it."
weight = 1

[extra]
icon = "speak"
example = "yappr speak \"Hello\" --voice af_sky"
usage = "yappr speak \"text\" [--voice <id>] [--speed <n>]"
+++

`speak` sends text to `POST /synthesize` and plays the WAV that comes back.
It needs the [server](@/server/running.md) running.

```sh
yappr speak "Hello from your terminal." --voice af_sky --speed 1.1
yappr chat "Tell me a joke" | yappr speak    # reads piped stdin when no text is given
```

## Flags

| Flag            | Meaning                                                              |
| :-------------- | :------------------------------------------------------------------- |
| `-v, --voice`   | Voice id. Run [`voices`](@/commands/voices-devices.md) for the list. Unknown ids fall back to the default voice. |
| `-s, --speed`   | Speaking-rate multiplier (`1.0` is normal). Qwen3-TTS ignores it.    |

Both default to the `[cli]` table in [config.toml](@/configuration.md).

## Server key

If the server has an API key, the CLI reads `YAPPR_API_KEY` from the shell or the top-level `api_key` in `config.toml`. It reads `.env` from the current folder only, so a key kept in the repo's `.env` is not found when you run `yappr` from another folder. Run from the repo, export the key, or set it in `config.toml`.

## Playback

macOS plays through `afplay`. Linux plays through `aplay` (`alsa-utils`).
Recording uses `ffmpeg` on both.
