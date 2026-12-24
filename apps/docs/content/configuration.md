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
| `server`   | `YAPPR_SERVER_URL` (env) | the server's `port` on localhost | Speech server URL, for a server on another machine. |

## Server settings

Every server setting is a `YAPPR_*` environment variable. In `config.toml`,
write it lowercase without the prefix. Priority, highest first: `YAPPR_*` env
vars, then `.env`, then `config.toml`, then the defaults. The `.env` is the one
at the root of the checkout: `yappr serve` and the background service start the
server there. The server ignores the `[cli]` table. The CLI and Studio read the
server's address, key and engines from the same places in the same order, from
any folder. A file or variable that they cannot read stops the command: they
never guess a server.

| Setting            | Default                                        | Meaning                                                        |
| :----------------- | :--------------------------------------------- | :------------------------------------------------------------- |
| `host`             | `127.0.0.1`                                    | Bind address for `yappr serve`. Off loopback, set `api_key`.   |
| `port`             | `8000`                                         | Bind port.                                                     |
| `api_key`          | unset                                          | Key every route except `/health` and the API docs requires. The CLI sends it too. |
| `tts_backend`      | `kokoro`                                       | `kokoro`, `qwen3` (Apple Silicon, see [voice cloning](@/guides/voice-cloning.md)), `pocket` (Kyutai Pocket TTS, CPU), `ming` (Ming-3.0-tts, Apple Silicon) or `breeze` (Breeze TTS 2, Apple Silicon via MLX or Linux/CUDA via `breeze_url`, non-commercial weights). |
| `stt_backend`      | `whisper`                                      | `whisper` or `parakeet` (Parakeet TDT v3, 25 European languages). |
| `qwen3_model`      | `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16` | Qwen3-TTS checkpoint.                                          |
| `qwen3_lang`       | `english`                                      | Qwen3 language. `auto` guesses it per clip and bends the intonation. |
| `qwen3_temperature` | `0.6`                                         | Qwen3 sampling temperature.                                    |
| `qwen3_seed`       | `0`                                            | Reseeded before every generation, so a re-render repeats. Unset for random. |
| `qwen3_instruct`   | unset                                          | Style instruction for CustomVoice checkpoints. Base ignores it. |
| `ming_model`       | `mlx-community/Ming-3.0-tts-0.5B-bf16`        | Ming-3.0-tts checkpoint.                                       |
| `ming_lang`        | unset (`en`)                                   | Ming language: `zh`, `de`, `es`, `fr`, `ko` or `ja`.           |
| `breeze_model`     | `mlx-community/Breeze-TTS-2-mlx`               | Breeze TTS 2 MLX checkpoint. `…-mlx-8bit` and `…-mlx-4bit` use less memory. Ignored when `breeze_url` is set. |
| `breeze_url`       | unset                                          | Upstream Breeze PyTorch server URL (`python -m breeze_infer.api …`), e.g. `http://127.0.0.1:7860`. Use on Linux/CUDA or to target a remote GPU. |
| `breeze_voices`    | `narrator`, `aria`, `sage`, `max`              | Table of voice id → design instruction. Setting it replaces the whole table; the first entry is the default. |
| `pronunciations`   | `{}`                                           | Table of whole-word, case-sensitive respellings, e.g. `SQL = "sequel"`. Env: JSON. |
| `pace_wps`         | unset                                          | Stretch non-streamed speech toward this many words a second (at most ±15%). |
| `loudness_lufs`    | unset                                          | Normalize non-streamed speech to this loudness, e.g. `-16`.    |
| `whisper_model`    | `small.en`                                     | faster-whisper model, e.g. `base.en`, `medium.en`, `distil-small.en`. |
| `stt_device`       | `cpu`                                          | `cpu` or `mps` (Metal, about 3x faster on Apple Silicon).      |
| `stt_compute_type` | `int8`                                         | CTranslate2 precision.                                         |
| `stt_beam_size`    | `1`                                            | Whisper beam size.                                             |
| `stt_vad`          | `true`                                         | Voice-activity filter before transcription.                    |
| `stt_diarize`      | `false`                                        | [Speaker labels](@/server/running.md#speaker-labels) in `scribe` notes. Needs the `diarize` extra (`yappr setup` installs it). |

`pronunciations` is a table in `config.toml`:

```toml
pace_wps = 2.5
loudness_lufs = -16

[pronunciations]
SQL = "sequel"
```

The server applies the respellings to every TTS request, streamed too. Pace,
loudness and silence trimming apply only to non-streamed speech. See
[Running the server](@/server/running.md#narration).

## Environment variables (CLI)

| Variable             | Purpose                                              |
| :------------------- | :--------------------------------------------------- |
| `YAPPR_SERVER_URL`   | Speech server URL. Overrides `[cli] server`.         |
| `YAPPR_API_KEY`      | Key to send the server. Else `.env`, then `api_key`. |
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
