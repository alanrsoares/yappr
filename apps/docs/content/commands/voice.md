+++
title = "voice"
description = "Push-to-talk loop: mic → Whisper → LLM with MCP tools → Kokoro → speakers."
weight = 4

[extra]
icon = "voice"
example = "bun run voice -- --model qwen2.5:14b --voice af_sky"
usage = "bun run voice [-- --voice <id>] [--speed <n>] [--provider <p>] [--model <id>] [--device <id>]"
+++

`voice` is a spoken conversation with an LLM. Each turn:

1. Press **Enter** to start recording. Recording stops after 1.2 s of quiet
   that follows speech, or when you press **Enter** again.
2. Whisper transcribes what you said.
3. The chat model answers, calling MCP tools if it needs to. The reply
   streams to the terminal.
4. The reply is synthesized and played while it streams. The first chunk can
   be a clause (cut at `,` `;` `:` or a dash, after at least 18 characters),
   so speech starts sooner. Later chunks are whole sentences.

The conversation keeps its context until you quit with **Ctrl+D**.

{{ <figure name="voice-loop" caption="One turn of the voice loop." /> }}

```sh
bun run voice -- --model qwen2.5:14b --voice af_sky
```

It needs both the [server](@/server/running.md) and a chat provider (Ollama
by default).

## Flags

`voice` takes every flag from [`speak`](@/commands/speak.md),
[`transcribe`](@/commands/transcribe.md) and [`chat`](@/commands/chat.md):

| Flag             | Meaning                         |
| :--------------- | :------------------------------ |
| `-v, --voice`    | TTS voice id.                   |
| `-s, --speed`    | TTS speaking rate.              |
| `-p, --provider` | `ollama` or `openrouter`.       |
| `-m, --model`    | Chat model id.                  |
| `-d, --device`   | Mic id.                         |

Quiet is anything below -35 dB (ffmpeg `silencedetect`). **Enter** always
ends the turn. [`transcribe`](@/commands/transcribe.md) stops on **Enter**
only.

Use a model that supports tool calling, such as `qwen2.5`, if you want MCP
tools in the loop.
