# Yappr

Yappr is a local voice server and a headless CLI. The server runs Kokoro TTS and Whisper STT and exposes an ElevenLabs-compatible TTS API. The CLI chats with Ollama or OpenRouter and can call MCP tools.

It targets Apple Silicon. Audio and transcripts stay on your machine; chat leaves it only when you pick `--provider openrouter`.

## Features

- **Kokoro TTS:** the 82M-parameter Kokoro model. On Apple Silicon, Qwen3-TTS can replace it and clone a voice from a short reference clip. Kyutai Pocket TTS is a CPU option with 27 preset voices, and Ming-3.0-tts is a second Apple Silicon option with cloning (see `python/README.md`).
- **Whisper STT:** local speech-to-text via `faster-whisper`, or Parakeet TDT v3 for 25 European languages.
- **Chat:** Ollama models such as `qwen2.5`, or OpenRouter.
- **MCP tools:** loaded from `~/.config/yappr/mcp.json` or `~/.cursor/mcp.json` (override with `$YAPPR_MCP_CONFIG`).
- **Voice loop:** push-to-talk: mic → Whisper → LLM (with MCP tools) → Kokoro.
- **Narration:** respellings for words the engine misreads, and optional pace and loudness targets for every clip.
- **ElevenLabs-compatible API:** point ElevenLabs clients at the local server. Text to speech and text to dialogue.

## Architecture

- **CLI and SDK (Bun + TypeScript):** chat, MCP tool calls, recording and playback.
- **Inference server (Python + FastAPI):** Kokoro and Whisper.

### Monorepo layout

Bun workspaces:

- `apps/cli/` — headless CLI: `speak`, `transcribe`, `chat`, `voice`, `voices`, `devices`, `scribe`.
- `packages/sdk/` — `@yappr/sdk` — Speech client for the server, MCP tools, MCP path cascade.
- `packages/lib/` — `@yappr/lib` — shared utilities (`TaggedError`, narration text).
- `python/` — FastAPI inference server, with a `Dockerfile` for a CPU image.

## Getting started

### Prerequisites

- **Bun:** `curl -fsSL https://bun.sh/install | bash`
- **uv:** `curl -LsSf https://astral.sh/uv/install.sh | sh` (Python env manager)
- **Python 3.11+** (uv can install one for you if missing)
- **System Dependencies:**

  ```bash
  brew install sox ffmpeg espeak-ng ollama
  ```

  On Linux, install `ffmpeg`, `espeak-ng`, `pulseaudio-utils` (`pactl`) and `alsa-utils` (`aplay`). The CLI records through PulseAudio or PipeWire. Other platforms can use `chat` and `voices` but not the mic or playback.

### Installation

```bash
git clone https://github.com/alanrsoares/yappr.git
cd yappr

./setup.sh
```

The setup script installs JS deps with Bun and Python deps with `uv sync`.

To put `yappr` on your PATH (links it into `~/.bun/bin`):

```bash
cd apps/cli && bun link
```

Then `yappr speak "hi"` works from any folder, the same as `bun run speak -- "hi"` from the repo root.

### Manual install

```bash
bun install
cd python && uv sync --extra dev
```

## Usage

### 1. Start the Inference Server

The server must be running in a separate terminal to handle TTS and STT requests.

```bash
bun run serve    # or: yappr serve
```

The first run downloads the Kokoro and Whisper models (about 810MB).

The server listens on `127.0.0.1:8000`. To serve your LAN, set `YAPPR_HOST` and `YAPPR_API_KEY`. To run it in a container, see `python/README.md`.

### 2. Start Ollama

`chat`, `voice` and the `scribe` summary need a running Ollama server with a pulled model (skip this for `--provider openrouter`):

```bash
ollama serve                # or the Ollama app
ollama pull qwen2.5:14b
```

### 3. Voice loop

Talk to a local LLM and hear the reply. Press Enter to start recording. A pause of 1.2 s after you speak ends your turn, or press Enter again. Ctrl+D quits. The conversation keeps its context until you quit.

```bash
bun run voice -- --model qwen2.5:14b --voice af_sky
```

### 4. One-shot commands

```bash
bun run speak -- "Hello from your terminal." --voice af_sky --speed 1.1
bun run transcribe                 # record until Enter, print the text
bun run chat -- "What is the capital of France?" --model qwen2.5:14b
bun run voices                     # * marks the default voice
bun run devices                    # list mic ids for --device
```

Piped stdin works too: `speak` reads it when no text is given, and `chat` adds it after the prompt: `git diff | yappr chat "review this" | yappr speak`.

Flags: `--voice`, `--speed`, `--model`, `--provider ollama|openrouter`, `--device <mic id>`, `--out <file>` (scribe). Env: `YAPPR_SERVER_URL` (speech server, default `http://localhost:8000`), `YAPPR_API_KEY` (the server's key, else top-level `api_key` in `config.toml`), `OLLAMA_HOST`, `OPENROUTER_API_KEY`, `YAPPR_MCP_CONFIG`.

### 5. Meeting notes (scribe)

`scribe` records in 30 s chunks, appends each transcript line to a markdown file as it goes, and adds a summary (key points, decisions, action items) when you press Enter. The summary runs without MCP tools.

```bash
bun run scribe -- --device 0 --out notes.md --model qwen2.5:14b
```

To capture a call's audio as well as your mic on macOS, install [BlackHole](https://github.com/ExistentialAudio/BlackHole). In Audio MIDI Setup, create a Multi-Output Device (speakers + BlackHole) for the call output and an Aggregate Device (mic + BlackHole) for input. Pass the Aggregate Device's index from `bun run devices` to `--device`.

### 6. ElevenLabs-compatible API

ElevenLabs clients can use the server as a drop-in replacement. Set their base URL to `http://127.0.0.1:8000`. If the server sets `api_key`, set the client's API key to the same value. See `python/README.md`.

## Configuration

`~/.config/yappr/config.toml` (or `$XDG_CONFIG_HOME/yappr/config.toml`) holds defaults. Top-level keys configure the server (see `python/README.md`). The `[cli]` table sets CLI defaults, and flags override them:

```toml
#:schema /path/to/yappr/config.schema.json
tts_backend = "qwen3"

[cli]
voice = "af_sky"
provider = "ollama"
model = "qwen2.5:14b"
```

The `#:schema` line gives autocomplete in editors that use Taplo (Even Better TOML). `bun run config:schema` regenerates `config.schema.json` after a setting changes.

Yappr reads MCP servers from the first match:

1. `$YAPPR_MCP_CONFIG` env var (explicit override)
2. `~/.config/yappr/mcp.json` (neutral default; honours `$XDG_CONFIG_HOME`)
3. `~/.cursor/mcp.json` (Cursor preset — zero-config for Cursor users)

Use a model that supports tool calling (such as `qwen2.5`) to call those tools.

## Privacy

- TTS, STT and Ollama chat run locally.
- `--provider openrouter` sends chat messages to OpenRouter.
- MCP servers run with your permissions and can reach whatever they are configured for.
- Yappr collects no usage data.

## License

MIT
