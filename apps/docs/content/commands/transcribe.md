+++
title = "transcribe"
description = "Record from the mic until you press Enter, then print the transcript."
weight = 2

[extra]
icon = "transcribe"
example = "bun run transcribe -- --device 0"
usage = "bun run transcribe [-- --device <id>]"
+++

`transcribe` records from the mic, stops when you press Enter, sends the
audio to `POST /transcribe` and prints the text to stdout. That makes it easy
to pipe:

```sh
bun run transcribe | pbcopy
```

## Flags

| Flag           | Meaning                                                          |
| :------------- | :--------------------------------------------------------------- |
| `-d, --device` | Mic id from [`devices`](@/commands/voices-devices.md). Defaults to the system input. |

A mic failure is reported straight away instead of after you press Enter.

The default Whisper model is `small.en`. See [Running the server](@/server/running.md#models-and-cache)
to change it or move it to the GPU.
