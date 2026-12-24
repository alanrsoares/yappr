# Yappr inference server (Python)

TTS (**Kokoro** [`hexgrad/Kokoro-82M`](https://huggingface.co/hexgrad/Kokoro-82M) v1 weights via `kokoro>=0.9.4`) and STT (Whisper) FastAPI server. Kept to the same standards as the Bun/TS side: **type safety**, **explicit error handling**, **clear separation of side effects**.

## Standards

- **Typing**: Full type hints; `mypy --strict` (see `pyproject.toml`). No untyped defs.
- **Errors**: Use the `Result[T, E]` type (`result.py`), neverthrow-style. Core logic returns `Ok(value)` or `Err(exception)`; HTTP layer maps to status codes.
- **Layering**: hexagonal. `ports.py` = engine protocols, `adapters/` = Kokoro/Qwen3/Pocket/Ming/Breeze/Whisper/Parakeet, `composition.py` = settings-driven wiring, `speech.py` = TTS policy and the turn (one render at a time), `voices.py` = saved voices, `diarization.py` = speaker labels, `narration.py` = respelling, trim, pace and loudness, `server.py` = FastAPI routes only (call a port, translate the Result to HTTP). Settings reach adapters only through `composition.py`: adapters take plain options and never import `config`, and the core and routes never import adapters. `tests/test_architecture.py` enforces this. A new TTS engine is one adapter file plus one loader in `_TTS_LOADERS`.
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
# loopback only; for LAN: YAPPR_HOST=0.0.0.0 YAPPR_API_KEY=… uv run python server.py
```

`host` (default `127.0.0.1`) and `port` (default `8000`) set the bind address; `uvicorn server:app --host … --port …` still works too. Off loopback without `api_key`, the server logs a warning: every route, including `/shutdown`, is open to the network.

### API key

Set `api_key` (`YAPPR_API_KEY`) to require a key. Then every route except `/health` and the API docs (`/docs`, `/openapi.json`) needs it, as `xi-api-key: <key>` or `Authorization: Bearer <key>`. Otherwise the server returns 401 `{"detail": "Invalid or missing API key."}`. CORS preflights pass. ElevenLabs clients already send `xi-api-key`, so set their key to the same value. Unset means no auth.

The CLI and Studio send `YAPPR_API_KEY`, else the key in the repo's `.env`, else the top-level `api_key` in `~/.config/yappr/config.toml`. `bun run stop:py` sends `YAPPR_API_KEY`.

## Container

`Dockerfile` builds a CPU image with Kokoro or Pocket TTS, plus Whisper. Qwen3 needs MLX and is not included.

```bash
docker build -t yappr python
docker run -p 8000:8000 -e YAPPR_API_KEY=… -v yappr-models:/root/.cache yappr
```

Pick the engine with `YAPPR_TTS_BACKEND=kokoro|pocket`. Weights download on first start into `/root/.cache`; keep it on a volume. The image sets `YAPPR_HOST=0.0.0.0`, so set an API key.

## Models and cache

On first launch the server downloads two model bundles into the Hugging Face cache (default `~/.cache/huggingface/hub`, overridable with `$HF_HOME`):

| Model        | Default          | Size   | Override                       |
| ------------ | ---------------- | ------ | ------------------------------ |
| Kokoro TTS   | `hexgrad/Kokoro-82M` v1 | ~330MB | (pinned in `adapters/kokoro_engine.py`) |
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

- `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16` (default, about 4.5GB): clones the voice in `reference` (`{"audio_path", "transcript"}` on `POST /synthesize`). It has no preset voices; without a reference the model picks one, and `GET /voices` returns `default`.
- `mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16` (about 2.4GB): the same, smaller and faster.
- `mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16` or `…-1.7B-CustomVoice-bf16`: preset speakers (`Ryan`, `Aiden`, …), no cloning. Voice ids match case-insensitively; unknown ids fall back to the first speaker (the default voice), as on every engine.

`speed` is ignored. On an M-series Mac, 1.7B renders at about 1.2x real time (first streamed piece in about 1.2 s), so a stream can have gaps; 0.6B renders at about 0.8x real time. Kokoro is faster.

More settings (`YAPPR_*` or top-level `config.toml` keys):

| Setting             | Default   | Meaning |
| ------------------- | --------- | ------- |
| `qwen3_lang`        | `english` | Language. mlx-audio's `auto` guesses it per clip and bends the intonation. |
| `qwen3_temperature` | `0.6`     | Sampling temperature. |
| `qwen3_seed`        | `0`       | Reseeded before every generation, so a re-render repeats. Unset for random. |
| `qwen3_instruct`    | unset     | Style instruction for CustomVoice checkpoints, e.g. `"Calm, clear narration at an even pace."`. Base ignores it. |

## Kyutai Pocket TTS (CPU)

`YAPPR_TTS_BACKEND=pocket` swaps Kokoro for Kyutai Pocket TTS (CPU, via torch). It needs the `pocket` extra:

```bash
uv sync --extra dev --extra pocket
YAPPR_TTS_BACKEND=pocket uv run python server.py
```

It has 27 preset voices from the package catalog (`alba` is the default; others include `marius`, `jean`, `anna`). `speed` is ignored. Reference-audio cloning works only when the gated cloning weights download: accept the terms on Hugging Face and set `HF_TOKEN`. Without them you get the preset voices only, and `tts_features.cloning` is false.

## Ming-3.0-tts (Apple Silicon)

`YAPPR_TTS_BACKEND=ming` uses Ming-3.0-tts 0.5B through mlx-audio (the `mlx` extra). It has five English voices (`US_James` default, `US_Emma`, `UK_George`, `UK_Charlotte`, `US_Stella`) and clones from a reference clip plus its exact transcript. Output is 44.1 kHz at about real time; streaming yields one piece per fragment of about 24 words. `speed` is ignored, and numbers must be written as words. `YAPPR_MING_LANG` (`zh`, `de`, `es`, `fr`, `ko`, `ja`) picks another language; `YAPPR_MING_MODEL` the checkpoint.

## Breeze TTS 2 (Apple Silicon or Linux/CUDA)

`YAPPR_TTS_BACKEND=breeze` uses [Breeze TTS 2](https://huggingface.co/BreezeBlue/Breeze-TTS-2) (3.5B, English and Chinese). **The weights are for research and non-commercial use only**; the code is Apache 2.0.

- **Apple Silicon**: runs in-process through mlx-audio (the `mlx` extra). On an M-series Mac with 32 GB, the default bf16 checkpoint (7.6 GB) renders at about 2x real time, with about 1.3 s to the first streamed piece (expect gaps when streaming). `YAPPR_BREEZE_MODEL=mlx-community/Breeze-TTS-2-mlx-8bit` (4.6 GB) or `…-4bit` (3 GB) trade quality for speed and memory.
- **Linux / CUDA (or remote GPU)**: run the upstream PyTorch streaming server from [`breezeblue-ai/breeze-tts`](https://github.com/breezeblue-ai/breeze-tts) (e.g. `python -m breeze_infer.api BreezeBlue/breeze-tts-2 --host 127.0.0.1 --port 7860`, add `--fast-all` on 16+ GB GPUs, or use its Docker image with `FLASH_ATTN_CUDA_ARCHS=120` for RTX 5090 / Blackwell) and set `breeze_url` / `YAPPR_BREEZE_URL=http://127.0.0.1:7860`. No `mlx` extra is needed when `breeze_url` is set.

It has no preset speakers. Each voice is a design instruction in `breeze_voices` (`narrator` default, `aria`, `sage`, `max`). The first request for a voice designs it once from the instruction (about 25 s on Apple Silicon), then every line clones that clip, so the voice holds across sentences, requests and restarts. A reference clip plus its exact transcript clones that speaker instead. Inline events such as `(laugh)` and `(sigh)` work in the text. `speed` is ignored. Output is 24 kHz.

```toml
tts_backend = "breeze"
# breeze_url = "http://127.0.0.1:7860"  # Linux/CUDA or remote breeze_infer.api

[breeze_voices]  # replaces the whole default table; the first entry is the default
host = "A calm, friendly woman in her thirties with a clear, warm podcast voice."
```

## Parakeet STT

`YAPPR_STT_BACKEND=parakeet` swaps Whisper for Parakeet TDT 0.6B v3 (25 European languages). It runs on `parakeet-mlx` on Apple Silicon and `onnx-asr` on CPU elsewhere; the `parakeet` extra installs the right one:

```bash
uv sync --extra dev --extra parakeet
YAPPR_STT_BACKEND=parakeet uv run python server.py
```

It decodes WAV, FLAC and OGG only (no webm or m4a) and reports no language or confidence.

## Speaker labels

`YAPPR_STT_DIARIZE=1` with the `diarize` extra (`uv sync --inexact --extra dev --extra diarize`; `--inexact` keeps the backend extras you already have) loads a `Diarizer` (sherpa-onnx on CPU: pyannote segmentation 3.0, MIT, plus NeMo TitaNet small, CC-BY-4.0). `POST /transcribe` then honours a `speakers` form field and returns `segments` and updated `speakers`. `diarization.py` gives each word a speaker and matches voices across chunks; the client carries the voiceprints, so the server stays stateless. A diarizer failure costs only the labels.

## Narration

Server settings that shape speech on every TTS route:

- `[pronunciations]` table (env `YAPPR_PRONUNCIATIONS` as JSON): whole-word, case-sensitive respellings, applied before synthesis to every request, streamed too. Callers keep the real spelling.
- `pace_wps` (unset = off): time-stretch non-streamed speech toward this many words a second, pitch kept, at most ±15%. `2.5` suits demo narration.
- `loudness_lufs` (unset = off): normalize non-streamed speech to this integrated loudness (ITU-R BS.1770); `-16` is typical. Gain never pushes a sample past -1 dBFS, so a very peaky clip can end quieter than the target.

```toml
pace_wps = 2.5
loudness_lufs = -16

[pronunciations]
SQL = "sequel"
```

Non-streamed speech always has leading and trailing silence trimmed (frames 45 dB below the loudest; 60 ms kept at each edge). Streaming routes apply only the pronunciations.

## ElevenLabs-compatible API

ElevenLabs clients work against yappr by swapping the base URL to `http://127.0.0.1:8000`:

- `POST /v1/text-to-speech/{voice_id}?output_format=pcm_24000` with `{"text": "...", "model_id": "..."}`. `voice_id` is an engine voice (`af_sky`, see `GET /v1/voices`); `model_id` is ignored; `xi-api-key` is checked only when `api_key` is set; `voice_settings.speed` maps to the engine speed. Unknown ids use the engine's default voice; add `strict=1` to get a 404 instead, also for a saved voice when the engine cannot clone. `voice` on `POST /synthesize` takes the same ids, saved voices included.
- `output_format`: `pcm_<rate>` (raw s16le mono, no header) or `wav_<rate>` for 8000/16000/22050/24000/44100/48000, or `mp3_22050_32`, `mp3_24000_48`, `mp3_44100_{32,64,96,128,192}`. Default `mp3_44100_128`, as on ElevenLabs. Anything else is a 422.
- `POST /v1/text-to-speech/{voice_id}/stream` takes the same body and formats, and sends audio as the engine renders it (Qwen3: about 0.5 s pieces, first byte in about 0.5 s; Kokoro: one piece per text segment). Errors before the first piece are 4xx/5xx as above; a failure after that ends the stream early.
- `POST /v1/text-to-speech/{voice_id}/with-timestamps` takes the same body and formats and returns JSON `{"audio_base64", "alignment", "normalized_alignment"}`, each alignment with `characters`, `character_start_times_seconds` and `character_end_times_seconds`. The loaded STT engine listens to the clip to find the timings, which adds the time of one transcription. Without an STT engine, or when it fails, the characters are spread evenly over the clip and drift around pauses. `normalized_alignment` equals `alignment`.
- `POST /v1/text-to-dialogue?output_format=…` with `{"inputs": [{"text": "...", "voice_id": "..."}]}` renders each turn in its voice with the narration settings and joins them with a 0.3 s pause into one clip. Loudness is set once over the whole clip. Same formats and default. `model_id` and other fields are ignored. 422 for empty `inputs` or an unsupported format, 503 when TTS is not loaded, 500 when a turn fails. No streaming variant.
- `GET /v1/voices` returns `{"voices": [{"voice_id", "name", "source"}]}` (`source` is `engine` or `cloned`). On an engine that clones (or with `all=1`), voices added with `POST /v1/voices/add` come after the engine's own. `metadata=1` adds each saved voice's `transcript` and `design`.
- `POST /v1/voices/add` takes a multipart `name` and `files` (only the first file is used; `description`, `labels` and `remove_background_noise` are ignored) and returns `{"voice_id", "requires_verification": false}`. The active STT engine transcribes the sample, and the clip (as mono WAV) and transcript are saved under `voices_dir` (default `~/.yappr/voices`, env `YAPPR_VOICES_DIR`). The text-to-speech, stream and dialogue routes then clone the voice for that `voice_id`. 422 when the engine can't clone (Qwen3 Base checkpoints can) or the sample is unreadable or has no speech, 503 when TTS or STT is not loaded. `DELETE /v1/voices/{voice_id}` removes an added voice (`{"status": "ok"}`, 404 for any other id).
- `POST /v1/speech-to-text` takes a multipart `file` and returns `{"text", "language_code", "language_probability", "words"}` from the active STT engine. Each entry of `words` has `text`, `type` (`word` or `spacing`), `start` and `end`; `logprob` is left out. `timestamps_granularity=none` leaves `words` empty, and `character` gives words too. Other fields are ignored. 503 when STT is not loaded, 500 when transcription fails.
- `POST /v1/forced-alignment` takes a multipart `file` and its `text` and returns when each part of the text is spoken: `{"characters": [{"text", "start", "end"}], "words": [{"text", "start", "end", "loss"}], "loss"}`. The active STT engine listens, and the text keeps its own spelling. `loss` is 0 for a word that was heard as written and up to 1 for one whose time is a guess between its neighbours. 503 when STT is not loaded, 500 when transcription fails.
