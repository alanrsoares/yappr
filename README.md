# Yappr 🎙️🤖

Yappr is a high-performance, **100% local** voice assistant CLI and SDK. It combines state-of-the-art TTS/STT models with local LLMs (via Ollama) and extensible tools (via MCP).

Designed to run efficiently on Apple Silicon (M-series), Yappr ensures your voice data and conversations never leave your hardware.

## ✨ Features

- **Kokoro TTS:** Near human-level text-to-speech using the 82M parameter Kokoro model.
- **Whisper STT:** Fast, accurate local speech-to-text via `faster-whisper`.
- **Ollama Integration:** Seamlessly chat with local LLMs like `qwen2.5`, `mistral`, or `llama3`.
- **MCP (Model Context Protocol):** Auto-discovers tools from `~/.config/yappr/mcp.json` or `~/.cursor/mcp.json` (override with `$YAPPR_MCP_CONFIG` or in Settings). Your voice assistant can search files, check GitHub, use Figma, and more.
- **Voice loop:** Push-to-talk voice conversation: mic → Whisper → LLM (with MCP tools) → Kokoro.
- **ElevenLabs-compatible API:** Point ElevenLabs clients at the local server.

## 🏗️ Architecture

Yappr uses a hybrid architecture for maximum performance:

- **CLI/SDK (Bun + TypeScript):** Handles orchestration, MCP tool execution, and the headless CLI.
- **Inference Server (Python + FastAPI):** Wraps the heavy-lifting ML models (Kokoro & Whisper) for high-speed local inference.

### Monorepo layout

Bun workspaces:

- `apps/cli/` — headless CLI: `speak`, `transcribe`, `chat`, `voice`, `voices`.
- `packages/sdk/` — `@yappr/sdk` — TTS/STT clients, MCP manager, MCP path cascade, OpenAPI types.
- `packages/lib/` — `@yappr/lib` — shared utilities (`Result`/`ResultAsync`, unstated container).
- `python/` — FastAPI inference server.

## 🚀 Getting Started

### Prerequisites

- **Bun:** `curl -fsSL https://bun.sh/install | bash`
- **uv:** `curl -LsSf https://astral.sh/uv/install.sh | sh` (Python env manager)
- **Python 3.11+** (uv can install one for you if missing)
- **System Dependencies:**

  ```bash
  brew install sox ffmpeg espeak-ng ollama
  ```

### Installation

```bash
# Clone the repository
git clone https://github.com/alanrsoares/yappr.git
cd yappr

# Run the unified setup script
./setup.sh
```

The setup script installs JS deps with Bun and Python deps with `uv sync` (lockfile-driven, fast).

### Manual install

If you'd rather wire it up by hand:

```bash
bun install
cd python && uv sync --extra dev
```

## 📖 Usage

### 1. Start the Inference Server

The server must be running in a separate terminal to handle TTS and STT requests.

```bash
bun run serve
```

_(On first run, it will download the Kokoro and Whisper models ~400MB total)._

### 2. Voice loop

Talk to a local LLM and hear the reply. Press Enter to start and stop recording; Ctrl+D quits. The conversation keeps its context until you quit.

```bash
bun run voice -- --model qwen2.5:14b --voice af_sky
```

### 3. One-shot commands

```bash
bun run speak -- "Hello from your terminal." --voice af_sky --speed 1.1
bun run transcribe                 # record until Enter, print the text
bun run chat -- "What is the capital of France?" --model qwen2.5:14b
bun run voices
```

Flags: `--voice`, `--speed`, `--model`, `--provider ollama|openrouter`, `--device <mic index>`. Env: `OLLAMA_HOST`, `OPENROUTER_API_KEY`, `YAPPR_MCP_CONFIG`.

### 4. ElevenLabs-compatible API

ElevenLabs clients can use the server as a drop-in replacement. Set their base URL to `http://127.0.0.1:8000`. See `python/README.md`.

## 🛠️ Configuration

Yappr auto-discovers MCP servers via this cascade:

1. `$YAPPR_MCP_CONFIG` env var (explicit override)
2. `~/.config/yappr/mcp.json` (neutral default)
3. `~/.cursor/mcp.json` (Cursor preset — zero-config for Cursor users)

When using a model that supports tool-calling (like `qwen2.5`), you can ask Yappr to perform actions using those tools.

## 🔒 Privacy

All processing is local.

- **No** cloud APIs.
- **No** data collection.
- **No** subscription fees.
- Just you and your silicon.

## 📜 License

MIT
