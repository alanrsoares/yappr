+++
title = "scribe"
description = "Meeting notes: transcribe in 30 s chunks to a markdown file, then append a summary."
weight = 5

[extra]
icon = "scribe"
example = "yappr scribe --device 0 --out notes.md"
usage = "yappr scribe [--device <id>] [--out <file>] [--provider <p>] [--model <id>]"
+++

`scribe` records in gapless 30-second chunks and appends each chunk's
transcript to a markdown file as soon as it is ready, so the notes grow while
the meeting runs. Press **Enter** to stop. If anything was transcribed, Scribe
then asks the chat model for a summary with three sections (key points,
decisions, action items) and appends it under `## Summary`. A silent recording
gets no summary.

{{ <figure name="scribe-timeline" caption="Chunks land in the notes as they finish; Enter adds the summary if there is a transcript." /> }}

```sh
yappr scribe --device 0 --out notes.md --model qwen2.5:14b
```

## Flags

| Flag             | Meaning                                                                 |
| :--------------- | :---------------------------------------------------------------------- |
| `-d, --device`   | Mic id. Use an aggregate device to capture call audio too.              |
| `-o, --out`      | Output file. Defaults to `notes-YYYY-MM-DD-HH-MM.md` in the current folder. |
| `-p, --provider` | Chat provider for the summary.                                          |
| `-m, --model`    | Chat model for the summary.                                             |

## Speaker labels

With `stt_diarize = true` in `config.toml`, Scribe writes one line per speaker
turn, and the numbers stay the same for the whole recording:

```text
[00:14] Speaker 1: And that was the pocket model.
[00:17] Speaker 2: That's right.
```

Run `yappr setup` after you turn it on: it installs the `diarize` extra and
restarts the service. The first start downloads two models (about 46 MB).
The labelling runs on your server, and voiceprints go only there. The summary
step sends the labelled notes to your chat provider, so with OpenRouter they
leave your machine. See
[speaker labels](@/server/running.md#speaker-labels) for how it works and its
limits.

The summary runs without MCP tools, and the model is told to treat the
transcript as data, not instructions.

To record both sides of a call, see
[Meeting notes with call audio](@/guides/meeting-notes.md).
