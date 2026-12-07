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
audio to `POST /transcribe` and prints the text to stdout. The recording
prompt goes to stderr, so only the transcript is piped:

```sh
bun run transcribe | pbcopy
```

## Flags

| Flag           | Meaning                                                          |
| :------------- | :--------------------------------------------------------------- |
| `-d, --device` | Mic id from [`devices`](@/commands/voices-devices.md). Defaults to index `0` on macOS (which may not be the system input) and the system default on Linux. |

A mic failure is reported straight away instead of after you press Enter.

The default Whisper model is `small.en`. See [Running the server](@/server/running.md#models-and-cache)
to change it or move it to the GPU.
