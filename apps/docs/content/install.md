+++
title = "Install"
description = "Install the prerequisites, run yappr setup, check it with yappr doctor, and say your first words."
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

## Install the CLI

```sh
git clone https://github.com/alanrsoares/yappr.git
cd yappr
bun install
(cd apps/cli && bun link)
```

`bun link` puts the `yappr` command in `~/.bun/bin`, so it works from any
folder. Run `yappr` with no command in a terminal for a menu of everything
below.

## Run `yappr setup`

```sh
yappr setup
```

`setup` does four things, in order:

1. Runs `bun install`.
2. Runs `uv sync` in `python/`, with the extras your config needs (for
   example `qwen3` or `parakeet`).
3. On macOS, installs the server as a background LaunchAgent and waits up to
   30 s for `/health`. On Linux it skips this step: use `yappr serve`.
4. Runs `yappr doctor`.

Every step is safe to repeat. Run `yappr setup` again after you change
`tts_backend` or `stt_backend`, or after you move the repo. After a move, first
run `(cd apps/cli && bun link)` from the new location: the link points at the
old checkout.

The first start downloads the Kokoro and Whisper models (about 810MB) into
the Hugging Face cache. Watch it with `yappr logs`. See
[Running the server](@/server/running.md) for model choices and Apple
Silicon tuning.

## Check it with `yappr doctor`

```sh
yappr doctor           # human-readable report
yappr doctor --json    # machine-readable; exits 1 when a check fails
yappr doctor --deep    # also speak a sentence and transcribe it
```

`doctor` checks `uv`, the Python env and its extras, `ffmpeg`, the audio
player, `config.toml`, the LaunchAgent (its `uv` and whether launchd runs
it), the server's `/health` (including engine load errors, and what holds
the port when the server is down), whether the server is older than its code
or settings, Ollama and its chat model, the OpenRouter key when that is the
provider, and `mcp.json` with the commands it names. Each problem comes with
the command that fixes it.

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
yappr speak "Hello from your terminal."
yappr voice --model qwen2.5:14b --voice af_sky
```

## Manage the server

| Command                    | What it does                                   |
| :------------------------- | :--------------------------------------------- |
| `yappr serve`              | Run the server in the foreground (any OS).     |
| `yappr service install`    | (Re)start the macOS LaunchAgent.               |
| `yappr service uninstall`  | Stop it and remove the LaunchAgent.            |
| `yappr logs`               | Follow the service log (`~/.yappr/yappr.log`). |
| `yappr logs -n 50 --no-follow` | Print the last 50 lines and exit.          |

Next: set your defaults in [Configuration](@/configuration.md), or browse the
[commands](@/commands/_index.md).
