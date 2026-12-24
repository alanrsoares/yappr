+++
title = "setup & doctor"
description = "Install or repair yappr, check every requirement, and manage the background server."
weight = 0

[extra]
icon = "running"
example = "yappr setup"
usage = "yappr setup\nyappr doctor [--json] [--deep]\nyappr service install|uninstall\nyappr logs [-n <lines>] [--no-follow]"
+++

These commands set up and look after the machine, not your voice.

## setup

Installs or repairs everything yappr needs, then runs `doctor`. Every step
is safe to repeat.

```sh
yappr setup
```

1. `bun install`.
2. `uv sync` in `python/`, with the extras your `tts_backend` and
   `stt_backend` need.
3. macOS: install the LaunchAgent and wait up to 30 s for `/health`. Other
   platforms skip this: use [`yappr serve`](@/server/running.md).
4. `doctor`.

## doctor

Checks `uv`, the Python env and extras, `ffmpeg`, the audio player,
`config.toml`, the LaunchAgent (its `uv` and whether launchd runs it), the
server's `/health` (with engine load errors, and what holds the port when
the server is down), Ollama and its chat model, the OpenRouter key when
that is the provider, and `mcp.json` with the commands it names. Each
problem prints the command that fixes it. The exit code is 1 when any check
fails.

Two server warnings do not change the exit code:

- **Started before a file changed:** the server still runs older code or
  settings. Restart it.
- **Busy with a render, or stuck:** `/health` cannot answer during a render.
  Wait and try again, or look at `yappr logs`. A restart would end the
  render.

```sh
yappr doctor
yappr doctor --json    # { "ok": boolean, "checks": [...] }
yappr doctor --deep    # also speak a sentence and transcribe it
```

`/health` says that the engines loaded, not that they work. `--deep` speaks
one sentence, transcribes it, and fails when most of the words are missing.
It plays no sound and prints the time that each step took. The first run
after a long idle time is slower.

## service

macOS only. Manages the `local.yappr` LaunchAgent that runs the server at
login.

```sh
yappr service install     # write the plist and (re)start the server
yappr service uninstall   # stop it and remove the agent
```

Install refuses a non-loopback `host` unless `api_key` is set in
`config.toml` or the repo's `.env`: launchd does not inherit shell
variables.

## logs

Shows the service log, `~/.yappr/yappr.log`, and follows it.

```sh
yappr logs
yappr logs -n 50 --no-follow
```

| Flag              | Meaning                           |
| :---------------- | :-------------------------------- |
| `-n, --lines`     | Lines to show (default `100`).    |
| `--no-follow`     | Print and exit.                   |
