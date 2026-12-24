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
yappr serve                         # foreground, from any folder
# or, inside python/
uv run python server.py
```

## As a background service

On macOS, `yappr setup` installs the server as a LaunchAgent
(`local.yappr`). It starts at login and restarts if it exits.

```sh
yappr service install     # write the plist and (re)start the server
yappr service uninstall   # stop it and remove the agent
yappr logs                # follow ~/.yappr/yappr.log
yappr doctor              # confirm it is loaded and /health is ready
```

launchd does not inherit your shell environment. Put server settings in
`~/.config/yappr/config.toml` or the repo's `.env`, not in shell exports.
`service install` refuses to bind off loopback unless `api_key` is set
there.

It binds to loopback by default. `host` and `port` (`YAPPR_HOST`,
`YAPPR_PORT`) change the bind address.

## API key

Without `api_key`, the server has no authentication: anyone who can reach it
can synthesize, transcribe or `POST /shutdown`. Set `api_key`
(`YAPPR_API_KEY`) before you expose it on your LAN. Then every route except
`/health` and the API docs (`/docs`, `/openapi.json`) needs the key, as
`xi-api-key: <key>` or `Authorization: Bearer <key>`. A request without it
gets `401` `{"detail": "Invalid or missing API key."}`. CORS preflights pass.

```sh
YAPPR_HOST=192.168.1.20 YAPPR_API_KEY=change-me yappr serve
```

Off loopback without `api_key`, the server logs a warning at startup.
`uvicorn server:app --host … --port …` inside `python/` still works too.

On the other machines, point the CLI at it with `YAPPR_SERVER_URL` or
`server` in the [`[cli]` table](@/configuration.md):

```sh
YAPPR_SERVER_URL=http://192.168.1.20:8000 YAPPR_API_KEY=change-me yappr speak "hi"
```

The CLI and Studio send `YAPPR_API_KEY`, else the key in the repo's `.env`,
else the top-level `api_key` in `config.toml`. ElevenLabs clients already send `xi-api-key`: set their key to
the same value.

## Stopping it

`Ctrl+C` works in the normal case. A long native generation can block the
interpreter so that `SIGINT` waits for it. From another shell:

```sh
bun run stop:py    # POST /shutdown, or kill whatever holds :8000
```

`stop:py` sends `YAPPR_API_KEY` with the request.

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

`YAPPR_TTS_BACKEND=pocket` uses Kyutai Pocket TTS on the CPU (through torch).
Install its extra first:

```sh
cd python && uv sync --extra pocket
```

Pocket TTS has 27 preset voices; the default is `alba` (others include
`marius`, `jean` and `anna`). It has no speed control. It clones from a
reference clip only when the gated cloning weights download: accept the terms
on Hugging Face and set `HF_TOKEN`. Otherwise it has preset voices only, and
`tts_features.cloning` is false.

`YAPPR_TTS_BACKEND=ming` uses Ming-3.0-tts (0.5B, Apple Silicon, through the
`mlx` extra). It has five English voices (`US_James` is the default, then
`US_Emma`, `UK_George`, `UK_Charlotte` and `US_Stella`) and clones from a
reference clip with its exact transcript. Output is 44.1 kHz, and it runs at
about real time. Streaming yields one piece for each fragment of about 24
words. It has no speed control. Write numbers out as words. Set
`YAPPR_MING_LANG` to `zh`, `de`, `es`, `fr`, `ko` or `ja` for other languages.

`YAPPR_TTS_BACKEND=breeze` uses Breeze TTS 2 (3.5B, English and Chinese).
**The weights are for research and non-commercial use only.** On Apple Silicon
it runs in-process through the `mlx` extra; on Linux/CUDA (or to target a
remote GPU), run the upstream PyTorch streaming server from
`breezeblue-ai/breeze-tts` (`python -m breeze_infer.api BreezeBlue/breeze-tts-2
--host 127.0.0.1 --port 7860`, add `--fast-all` on 16+ GB GPUs, or use its Docker image with
`FLASH_ATTN_CUDA_ARCHS=120` for RTX 5090 / Blackwell) and set `breeze_url` /
`YAPPR_BREEZE_URL`.

It has no preset speakers: each voice is a design instruction in `breeze_voices`
(`narrator` is the default, then `aria`, `sage` and `max`). The first request
for a voice designs a seeded anchor clip (about 25 s on Apple Silicon),
and every later line clones that clip, so the voice holds across requests.
Anchors live in memory, at most 32: a restart or an eviction designs the
voice again, with the same seed. A `design` field on `/synthesize` describes a one-off voice the same
way, and a `reference` clip clones a speaker instead. Inline events such as
`(laugh)` and `(sigh)` work in the text. It has no speed control. Output is
24 kHz. On an M-series Mac, the default bf16 checkpoint (7.6 GB) renders at about 2x real time;
`YAPPR_BREEZE_MODEL=mlx-community/Breeze-TTS-2-mlx-8bit`
(4.6 GB) or `…-4bit` (3 GB) trade quality for speed and memory.

```toml
tts_backend = "breeze"
# breeze_url = "http://127.0.0.1:7860"  # Linux/CUDA or remote breeze_infer.api

[breeze_voices]  # replaces the whole default table; the first entry is the default
host = "A calm, friendly woman in her thirties with a clear, warm podcast voice."
```

## Swapping the STT engine

`YAPPR_STT_BACKEND=parakeet` replaces Whisper with Parakeet TDT 0.6B v3, which
covers 25 European languages. It runs through MLX on Apple Silicon and through
ONNX Runtime on the CPU everywhere else:

```sh
cd python && uv sync --extra parakeet
```

It reads WAV, FLAC and OGG but not webm or m4a, and it reports no language or
confidence.

## Speaker labels

`YAPPR_STT_DIARIZE=1` (or `stt_diarize = true`) lets `POST /transcribe` say who
speaks, with either STT engine. `yappr setup` installs what it needs; by hand:

```sh
cd python && uv sync --inexact --extra diarize
```

`--inexact` keeps the engine extras that are already installed.

It runs on the CPU through sherpa-onnx: pyannote segmentation 3.0 finds the
turns and NeMo TitaNet small tells the voices apart. On an M-series Mac, a 30 s
chunk takes about 4 s with Whisper. If the models fail to load, transcripts come
back without labels and `stt_features.diarization` in `/health` is `false`; the
reason is in `yappr logs`.

Limits: a word at the exact moment the speaker changes can land on the wrong
side, a very short reply can stay in the other speaker's turn, words spoken at
the same time get one speaker, and a voice first heard for only a second or two
can get a second number later.

## Narration

Three server settings shape the speech on every TTS route:

- `[pronunciations]` (env `YAPPR_PRONUNCIATIONS` as JSON): whole-word,
  case-sensitive respellings, e.g. `SQL = "sequel"`. The server applies them
  before synthesis, streamed requests too. Callers keep the real spelling.
- `pace_wps`: time-stretch each clip toward this many words a second, pitch
  kept, by at most ±15%. `2.5` suits demo narration.
- `loudness_lufs`: normalize each clip to this integrated loudness (ITU-R
  BS.1770); `-16` is typical. Gain never pushes a sample past -1 dBFS, so a
  very peaky clip can end quieter than the target.

`pace_wps` and `loudness_lufs` are off when unset. Non-streamed speech always
has the silence at both ends trimmed (frames 45 dB below the loudest; 60 ms
kept at each edge). Streaming routes apply only the pronunciations.

## Running in a container

`python/Dockerfile` builds a CPU image with Kokoro or Pocket TTS, plus
Whisper. Qwen3 needs MLX and is not included.

```sh
docker build -t yappr python
docker run -p 8000:8000 -e YAPPR_API_KEY=change-me -v yappr-models:/root/.cache yappr
```

Pick the engine with `YAPPR_TTS_BACKEND=kokoro` or `pocket`. Weights download
on first start into `/root/.cache`; keep it on a volume. The image sets
`YAPPR_HOST=0.0.0.0`, so set an API key.

## Checking it is up

`yappr doctor` checks the server along with the rest of your setup. To probe
it directly:

```sh
curl -s http://127.0.0.1:8000/health
```

```json
{
  "tts": "ready",
  "stt": "ready",
  "tts_backend": "kokoro",
  "stt_backend": "whisper",
  "tts_features": { "cloning": false, "speed": true, "named_voices": true, "design": false },
  "stt_features": { "diarization": false }
}
```

`tts_features` tells clients which controls make sense for the active engine.
