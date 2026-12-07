+++
title = "Install"
description = "Install the prerequisites, set up the repo, start the server and Ollama, and say your first words."
weight = 1
+++

Yappr runs from a clone of the repo. It targets Apple Silicon; Linux works
for recording and playback through PulseAudio or PipeWire. Other platforms
can use `chat` and `voices` but not the mic or playback.

## Prerequisites

- **Bun:** `curl -fsSL https://bun.sh/install | bash`
- **uv** (Python env manager): `curl -LsSf https://astral.sh/uv/install.sh | sh`
- **Python 3.11+** (uv installs one if missing)
- **System packages**

```sh
# macOS
brew install sox ffmpeg espeak-ng ollama
```

On Linux, install `ffmpeg`, `espeak-ng`, `pulseaudio-utils` (`pactl`) and
`alsa-utils` (`aplay`).

## Set up the repo

```sh
git clone https://github.com/alanrsoares/yappr.git
cd yappr
./setup.sh
```

`setup.sh` installs the JS dependencies with Bun and the Python dependencies
with `uv sync`. To do it by hand:

```sh
bun install
cd python && uv sync --extra dev
```

## Put `yappr` on your PATH

```sh
cd apps/cli && bun link
```

This links the `yappr` command into `~/.bun/bin`. Then `yappr speak "hi"`
works from any folder, and it is the same as `bun run speak -- "hi"` from
the repo root.

## Start the inference server

The server handles all TTS and STT requests. Keep it running in its own
terminal:

```sh
bun run serve    # or: yappr serve
```

The first run downloads the Kokoro and Whisper models (about 810MB) into the
Hugging Face cache. See [Running the server](@/server/running.md) for model
choices and Apple Silicon tuning.

## Start Ollama

`chat`, `voice` and the `scribe` summary need a running Ollama server with a
pulled model. Skip this if you use `--provider openrouter`.

```sh
ollama serve                # keep running, or start the Ollama app instead
# in a second terminal:
ollama pull qwen2.5:14b
```

## Try it

```sh
bun run speak -- "Hello from your terminal."
bun run voice -- --model qwen2.5:14b --voice af_sky
```

Next: set your defaults in [Configuration](@/configuration.md), or browse the
[commands](@/commands/_index.md).
