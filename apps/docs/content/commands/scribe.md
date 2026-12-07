+++
title = "scribe"
description = "Meeting notes: transcribe in 30 s chunks to a markdown file, then append a summary."
weight = 5

[extra]
icon = "scribe"
example = "bun run scribe -- --device 0 --out notes.md"
usage = "bun run scribe [-- --device <id>] [--out <file>] [--provider <p>] [--model <id>]"
+++

`scribe` records in gapless 30-second chunks and appends each chunk's
transcript to a markdown file as soon as it is ready, so the notes grow while
the meeting runs. Press **Enter** to stop. If anything was transcribed, Scribe
then asks the chat model for a summary with three sections (key points,
decisions, action items) and appends it under `## Summary`. A silent recording
gets no summary.

{{ <figure name="scribe-timeline" caption="Chunks land in the notes as they finish; Enter adds the summary if there is a transcript." /> }}

```sh
bun run scribe -- --device 0 --out notes.md --model qwen2.5:14b
```

## Flags

| Flag             | Meaning                                                                 |
| :--------------- | :---------------------------------------------------------------------- |
| `-d, --device`   | Mic id. Use an aggregate device to capture call audio too.              |
| `-o, --out`      | Output file. Defaults to `notes-YYYY-MM-DD-HH-MM.md` in the current folder. |
| `-p, --provider` | Chat provider for the summary.                                          |
| `-m, --model`    | Chat model for the summary.                                             |

The summary runs without MCP tools, and the model is told to treat the
transcript as data, not instructions.

To record both sides of a call, see
[Meeting notes with call audio](@/guides/meeting-notes.md).
