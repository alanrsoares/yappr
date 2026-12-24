<p align="center">
  <img src="apps/docs/static/yappr-hero.svg" alt="Seven Yapprs in a row, each with a waveform for a mouth" width="720">
</p>

# Yappr

Yappr is a local voice server, a headless CLI and a web Studio. The server runs Kokoro TTS and Whisper STT and exposes an ElevenLabs-compatible TTS API. The CLI chats with Ollama or OpenRouter and can call MCP tools.

It targets Apple Silicon. Audio and transcripts stay on your machine; chat leaves it only when you pick `--provider openrouter`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/docs/static/studio-dark.png">
  <img src="apps/docs/static/studio-light.png" alt="Yappr Studio: a voice speaks a script while its words light up">
</picture>

## Features

- **Yappr Studio:** a local web page to speak, clone and design voices. Every voice has its own face, and its mouth moves with the audio.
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

- `apps/studio/` — Yappr Studio: local web page to speak, clone and design voices (`yappr studio`).
- `apps/cli/` — headless CLI: `setup`, `doctor`, `service`, `logs`, `serve`, `speak`, `transcribe`, `chat`, `voice`, `voices`, `devices`, `scribe`, `book`.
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
bun install
(cd apps/cli && bun link)   # puts `yappr` on your PATH (~/.bun/bin)

yappr setup
```

`yappr setup` syncs the Python env (with the extras your configured TTS/STT backends need), installs the server as a macOS LaunchAgent, waits for `/health`, and runs `yappr doctor`. Every step is idempotent: run it again after changing backends. If you move the repo, run `(cd apps/cli && bun link)` from the new location first, because the link points at the old checkout. On Linux it skips the LaunchAgent; use `yappr serve`.

Run `yappr` with no command in a terminal for a menu of the commands below.

### Check and manage the install

```bash
yappr doctor              # check every requirement; --json for machines, exits 1 on failure
yappr doctor --deep       # also speak a sentence and transcribe it, to prove the engines work
yappr logs                # follow the service log (~/.yappr/yappr.log); -n 50 --no-follow to print and exit
yappr service install     # (re)start the LaunchAgent
yappr service uninstall   # stop it and remove the agent
```

The LaunchAgent does not inherit your shell env: put server settings (`api_key`, `host`, backends) in `~/.config/yappr/config.toml` or the repo's `.env`. The CLI and Studio read the same two files, from any folder, so they find the server's key and port without more setup.

## Usage

### 1. Start the Inference Server

On macOS, `yappr setup` already runs the server in the background; follow it with `yappr logs`. On Linux, or to run it in the foreground on macOS (run `yappr service uninstall` first, or the LaunchAgent holds the port):

```bash
yappr serve
```

The first run downloads the Kokoro and Whisper models (about 810MB). Follow progress with `yappr logs` (background service) or in the terminal (foreground).

The server listens on `127.0.0.1:8000`. To serve your LAN, set `YAPPR_HOST` and `YAPPR_API_KEY`. To run it in a container, see `python/README.md`.

### 2. Start Ollama

`chat`, `voice` and the `scribe` summary need a running Ollama server with a pulled model (skip this for `--provider openrouter`):

```bash
ollama serve                # or the Ollama app
ollama pull qwen2.5:14b
```

### 3. Voice loop

Talk to a local LLM and hear the reply. Press Enter to start recording. A pause of 1.2 s after you speak ends your turn, or press Enter again. Press Enter during a reply to cut in. Ctrl+D quits. The conversation keeps its context until you quit.

```bash
yappr voice --model qwen2.5:14b --voice af_sky
```

### 4. One-shot commands

```bash
yappr speak "Hello from your terminal." --voice af_sky --speed 1.1
yappr transcribe                 # record until Enter, print the text
yappr chat "What is the capital of France?" --model qwen2.5:14b
yappr voices                     # * marks the default voice
yappr devices                    # list mic ids for --device
```

Piped stdin works too: `speak` reads it when no text is given, and `chat` adds it after the prompt: `git diff | yappr chat "review this" | yappr speak`.

Flags: `--voice`, `--speed`, `--model`, `--provider ollama|openrouter`, `--device <mic id>`, `--out <file>` (scribe). Env: `YAPPR_SERVER_URL` (speech server, default: the server's `port` on localhost, 8000), `YAPPR_API_KEY` (the server's key, else the repo's `.env`, else top-level `api_key` in `config.toml`), `OLLAMA_HOST`, `OPENROUTER_API_KEY`, `YAPPR_MCP_CONFIG`.

### 5. Yappr Studio

```bash
yappr studio                     # --port <n>, --no-open
```

Studio opens in your browser and works against the running server. It has three workspaces:

- **Speak:** write a script, choose a voice and press ⌘⏎. Each render is kept as a take in your browser. After an edit, only the changed paragraphs render again.
- **Clone:** record or open 5 to 10 seconds of speech, trim it, correct the transcript and save it as a voice.
- **Design:** describe a voice in words, render takes and save the one you like.

Cloning, design and speed depend on the engine. Studio disables what the loaded engine cannot do. Press `?` for the shortcuts.

### 6. Meeting notes (scribe)

`scribe` records in 30 s chunks, appends each transcript line to a markdown file as it goes, and adds a summary (key points, decisions, action items) when you press Enter. The summary runs without MCP tools. Set `stt_diarize = true` in `config.toml` and run `yappr setup` to label speakers (`Speaker 1`, `Speaker 2`, …).

```bash
yappr scribe --device 0 --out notes.md --model qwen2.5:14b
```

To capture a call's audio as well as your mic on macOS, install [BlackHole](https://github.com/ExistentialAudio/BlackHole). In Audio MIDI Setup, create a Multi-Output Device (speakers + BlackHole) for the call output and an Aggregate Device (mic + BlackHole) for input. Pass the Aggregate Device's index from `yappr devices` to `--device`.

### 7. Audiobooks (book)

`book` narrates a Markdown, text or EPUB file into an M4B with chapter markers (`.m4a` and `.mp3` work too). In Markdown, the shallowest heading level splits chapters; a single top heading above deeper ones is the book title. EPUB chapters follow the spine. Project Gutenberg license headers and footers are skipped. Each chunk of a few sentences is rendered once and kept in `~/.yappr/books/`, so a rerun resumes after a failure or Ctrl+C. It also re-renders only the chunks whose text changed, for example after you fix a typo in the book.

```bash
yappr book novel.epub                       # → novel.m4b, engine default voice
yappr book story.md --voice narrator        # a Breeze design voice from [breeze_voices]
yappr book alice.epub --design "A warm, unhurried older woman with a soft British accent."
yappr book story.md --ref ~/me.wav --ref-text "Exact words in the clip." -o story.mp3
```

For one narrator across the book, use Qwen3 Base or Breeze: both clone a seeded anchor clip, so the voice stays the same between runs. With Breeze, `--design` describes the narrator in words, with no config change. The server designs that voice once and then clones it for every chunk (Breeze weights are non-commercial only). Set `loudness_lufs` (about -19) in `config.toml` so every chunk has the same loudness. Rendering takes about as long as the audio on Qwen3 1.7B on an Apple silicon Mac. If you change a voice's design, a `[pronunciations]` entry or the server's narration settings, delete the book's cache directory to render it again.

### 8. ElevenLabs-compatible API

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
