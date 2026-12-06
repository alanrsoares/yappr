# Yappr inference server (Python)

TTS (**Kokoro** [`hexgrad/Kokoro-82M`](https://huggingface.co/hexgrad/Kokoro-82M) v1 weights via `kokoro>=0.9.4`) and STT (Whisper) FastAPI server. Kept to the same standards as the Bun/TS side: **type safety**, **explicit error handling**, **clear separation of side effects**.

## Standards

- **Typing**: Full type hints; `mypy --strict` (see `pyproject.toml`). No untyped defs.
- **Errors**: Use the `Result[T, E]` type (`result.py`), neverthrow-style. Core logic returns `Ok(value)` or `Err(exception)`; HTTP layer maps to status codes.
- **Layering**: hexagonal. `ports.py` = engine protocols, `adapters/` = Kokoro/Whisper, `composition.py` = env-driven wiring, `server.py` = FastAPI routes only (call a port, translate the Result to HTTP).
- **Lint/format**: Ruff (lint + format). Run `ruff check .` and `ruff format .`.
- **Tests**: pytest in `tests/`. Use `YAPPR_TEST=1` so the server does not load Kokoro/Whisper in process.

## Commands

Uses [uv](https://docs.astral.sh/uv/) for env + deps. `uv.lock` is committed for reproducible installs.

```bash
# From repo root
cd python
uv sync --extra dev          # creates .venv, installs deps from uv.lock

uv run check                 # ruff lint + format check + mypy + pytest (same as CI)
uv run ruff format .         # apply formatting
```

No manual `activate` step — `uv run` resolves the project venv automatically. If you prefer an activated shell: `source .venv/bin/activate`.

## Run server

```bash
uv run python server.py
# loopback only; for LAN: uv run uvicorn server:app --host 0.0.0.0 --port 8000
```

## Models and cache

On first launch the server downloads two model bundles into the Hugging Face cache (default `~/.cache/huggingface/hub`, overridable with `$HF_HOME`):

| Model        | Default          | Size   | Override                       |
| ------------ | ---------------- | ------ | ------------------------------ |
| Kokoro TTS   | `hexgrad/Kokoro-82M` v1 | ~330MB | (pinned in `server.py`)        |
| Whisper STT  | `small.en`       | ~480MB | `$YAPPR_WHISPER_MODEL` (e.g. `base.en`, `medium.en`, `distil-small.en`) |

`small.en` is the default because `base.en` hallucinates "You" / "Thank you" on short or quiet clips. Set `YAPPR_WHISPER_MODEL=base.en` to revert if disk space or RAM is tight.

On Apple Silicon, `YAPPR_STT_DEVICE=mps` runs Whisper on CTranslate2's experimental Metal backend (about 3x faster than CPU `int8` for `small.en`). `YAPPR_STT_COMPUTE_TYPE` overrides precision (default `int8`).

## Global config

Every `YAPPR_*` setting can also go in `~/.config/yappr/config.toml` (or `$XDG_CONFIG_HOME/yappr/config.toml`), lowercase and without the prefix:

```toml
tts_backend = "qwen3"
stt_device = "mps"
```

Priority, highest first: `YAPPR_*` env vars, then `.env` in the start folder, then `config.toml`, then the defaults. The server ignores the `[cli]` table. After you add a setting to `Settings`, run `bun run config:schema`.

## Qwen3-TTS (Apple Silicon, voice cloning)

`YAPPR_TTS_BACKEND=qwen3` swaps Kokoro for [Qwen3-TTS](https://huggingface.co/Qwen) via `mlx-audio`. It needs the `mlx` extra:

```bash
uv sync --extra dev --extra mlx
YAPPR_TTS_BACKEND=qwen3 uv run python server.py
```

`YAPPR_QWEN3_MODEL` picks the checkpoint:

- `mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16` (default, about 2.4GB): clones the voice in `reference` (`{"audio_path", "transcript"}` on `POST /synthesize`). It has no preset voices; without a reference the model picks one, and `GET /voices` returns `default`.
- `mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16`: preset speakers (`Ryan`, `Aiden`, …), no cloning. Voice ids match case-insensitively; unknown ids fall back to the first speaker (the default voice), as on every engine.

`speed` is ignored. On an M-series Mac a warm request generates audio in about half its playback time; Kokoro is faster.

## ElevenLabs-compatible API

ElevenLabs clients work against yappr by swapping the base URL to `http://127.0.0.1:8000`:

- `POST /v1/text-to-speech/{voice_id}?output_format=pcm_24000` with `{"text": "...", "model_id": "..."}`. `voice_id` is an engine voice (`af_sky`, see `GET /v1/voices`); `model_id` and `xi-api-key` are ignored; `voice_settings.speed` maps to the engine speed.
- `output_format`: `pcm_<rate>` (raw s16le mono, no header) or `wav_<rate>` for 8000/16000/22050/24000/44100/48000, or `mp3_22050_32`, `mp3_24000_48`, `mp3_44100_{32,64,96,128,192}`. Default `mp3_44100_128`, as on ElevenLabs. Anything else is a 422.
- `POST /v1/text-to-speech/{voice_id}/stream` takes the same body and formats, and sends audio as the engine renders it (Qwen3: about 0.5 s pieces, first byte in about 0.5 s; Kokoro: one piece per text segment). Errors before the first piece are 4xx/5xx as above; a failure after that ends the stream early.
- `GET /v1/voices` returns `{"voices": [{"voice_id", "name"}]}`.
