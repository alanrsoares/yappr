+++
title = "Running the server"
description = "Start and stop the inference server, pick models, and tune Whisper for Apple Silicon."
weight = 1

[extra]
icon = "running"
usage = "yappr serve"
+++

The server listens on `http://127.0.0.1:8000` and loads its engines at
startup, logging progress with timings. Every CLI command except `chat` and
`devices` needs it.

{{ <figure name="server-layers" caption="Routes call ports; settings pick the adapters." /> }}

```sh
yappr serve                         # from any folder, once yappr is linked
bun run serve                       # from the repo root
# or, inside python/
uv run python server.py
```

It binds to loopback only. The server has no authentication: `xi-api-key` is
ignored, and anyone who can reach it can synthesize, transcribe or
`POST /shutdown`. To expose it on your LAN, bind to one trusted interface
only, or put it behind a reverse proxy that enforces authentication:

```sh
# bind to a trusted interface (not 0.0.0.0)
cd python && uv run uvicorn server:app --host 192.168.1.20 --port 8000
```

On the other machines, point the CLI at it with `YAPPR_SERVER_URL` or
`server` in the [`[cli]` table](@/configuration.md):

```sh
YAPPR_SERVER_URL=http://192.168.1.20:8000 yappr speak "hi"
```

## Stopping it

`Ctrl+C` works in the normal case. A long native generation can block the
interpreter so that `SIGINT` waits for it. From another shell:

```sh
bun run stop:py    # POST /shutdown, or kill whatever holds :8000
```

## Models and cache

On first launch the server downloads its models into the Hugging Face cache
(`~/.cache/huggingface/hub`, or `$HF_HOME`).

| Model       | Default                 | Size   | Override               |
| :---------- | :---------------------- | :----- | :--------------------- |
| Kokoro TTS  | `hexgrad/Kokoro-82M` v1 | ~330MB | Pinned.                |
| Whisper STT | `small.en`              | ~480MB | `YAPPR_WHISPER_MODEL`  |

`small.en` is the default because `base.en` hallucinates "You" and "Thank you"
on short or quiet clips. Set `YAPPR_WHISPER_MODEL=base.en` if disk or RAM is
tight; `medium.en` and `distil-small.en` also work.

## Whisper on Apple Silicon

`YAPPR_STT_DEVICE=mps` runs Whisper on CTranslate2's experimental Metal
backend, about 3x faster than CPU `int8` for `small.en`.
`YAPPR_STT_COMPUTE_TYPE` overrides the precision (default `int8`).

```toml
# ~/.config/yappr/config.toml
stt_device = "mps"
```

All settings are listed in [Configuration](@/configuration.md#server-settings).

## Swapping the TTS engine

`YAPPR_TTS_BACKEND=qwen3` replaces Kokoro with Qwen3-TTS, which can clone a
voice from a short clip. See [Voice cloning with Qwen3-TTS](@/guides/voice-cloning.md).

## Checking it is up

```sh
curl -s http://127.0.0.1:8000/health
```

```json
{
  "tts": "ready",
  "stt": "ready",
  "tts_backend": "kokoro",
  "stt_backend": "whisper",
  "tts_features": { "cloning": false, "speed": true, "named_voices": true }
}
```

`tts_features` tells clients which controls make sense for the active engine.
