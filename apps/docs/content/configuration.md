+++
title = "Configuration"
description = "config.toml for server and CLI defaults, environment variables, and where MCP servers are read from."
weight = 2
+++

One file holds the defaults for both halves of yappr:
`~/.config/yappr/config.toml` (or `$XDG_CONFIG_HOME/yappr/config.toml`).
Top-level keys configure the server. The `[cli]` table sets CLI defaults, and
command-line flags override them.

```toml
#:schema /path/to/yappr/config.schema.json
tts_backend = "qwen3"   # Apple Silicon + the mlx extra, see Voice cloning
stt_device = "mps"

[cli]
voice = "af_sky"
speed = 1.1
provider = "ollama"
model = "qwen2.5:14b"
device = "0"
server = "http://127.0.0.1:8000"
```

The `#:schema` line gives autocomplete in editors that use Taplo (Even Better
TOML). `bun run config:schema` regenerates `config.schema.json` after a
setting changes.

{{ <figure name="config-cascade" caption="Where each setting comes from, highest priority first." /> }}

## CLI defaults (`[cli]`)

| Key        | Flag             | Default       | Meaning                                       |
| :--------- | :--------------- | :------------ | :-------------------------------------------- |
| `voice`    | `--voice`, `-v`  | engine default | TTS voice id (see `yappr voices`).           |
| `speed`    | `--speed`, `-s`  | `1.0`         | Speaking-rate multiplier.                     |
| `provider` | `--provider`, `-p` | `ollama`    | `ollama` or `openrouter`.                     |
| `model`    | `--model`, `-m`  | `qwen2.5:14b` (Ollama) | Chat model id. Required for OpenRouter. |
| `device`   | `--device`, `-d` | macOS: index `0`; Linux: system default | Mic id from `yappr devices`. |
| `server`   | `YAPPR_SERVER_URL` (env) | `http://localhost:8000` | Speech server URL, for a server on another machine. |

## Server settings

Every server setting is a `YAPPR_*` environment variable. In `config.toml`,
write it lowercase without the prefix. Priority, highest first: `YAPPR_*` env
vars, then `.env` in the start folder, then `config.toml`, then the defaults.
The server ignores the `[cli]` table.

| Setting            | Default                                        | Meaning                                                        |
| :----------------- | :--------------------------------------------- | :------------------------------------------------------------- |
| `tts_backend`      | `kokoro`                                       | `kokoro` or `qwen3` (Apple Silicon, see [voice cloning](@/guides/voice-cloning.md)). |
| `stt_backend`      | `whisper`                                      | STT engine.                                                    |
| `qwen3_model`      | `mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16` | Qwen3-TTS checkpoint.                                          |
| `whisper_model`    | `small.en`                                     | faster-whisper model, e.g. `base.en`, `medium.en`, `distil-small.en`. |
| `stt_device`       | `cpu`                                          | `cpu` or `mps` (Metal, about 3x faster on Apple Silicon).      |
| `stt_compute_type` | `int8`                                         | CTranslate2 precision.                                         |
| `stt_beam_size`    | `1`                                            | Whisper beam size.                                             |
| `stt_vad`          | `true`                                         | Voice-activity filter before transcription.                    |

## Environment variables (CLI)

| Variable             | Purpose                                              |
| :------------------- | :--------------------------------------------------- |
| `YAPPR_SERVER_URL`   | Speech server URL. Overrides `[cli] server`.         |
| `OLLAMA_HOST`        | Ollama server URL, if not the default.               |
| `OPENROUTER_API_KEY` | Required for `--provider openrouter`.                |
| `YAPPR_MCP_CONFIG`   | Path to an MCP config file (overrides the cascade).  |

## MCP servers

`chat` and `voice` load MCP tools from the first file that exists:

1. `$YAPPR_MCP_CONFIG`
2. `~/.config/yappr/mcp.json` (honours `$XDG_CONFIG_HOME`)
3. `~/.cursor/mcp.json`, so Cursor users need no extra setup

See [MCP tools in chat](@/guides/mcp-tools.md) for the file format and model
choice.
