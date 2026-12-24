+++
title = "Voice cloning with Qwen3-TTS"
description = "Swap Kokoro for Qwen3-TTS on Apple Silicon and clone a voice from a 5–10 second clip."
weight = 2

[extra]
icon = "voice-cloning"
+++

Kokoro is fast but has a fixed set of voices. On Apple Silicon, Qwen3-TTS
(through `mlx-audio`) can clone a voice from a short reference clip, or speak
with preset speakers.

{{ <figure name="voice-cloning" caption="Clip + transcript set the voice; text sets the words." /> }}

## 1. Install the mlx extra

```sh
cd python
uv sync --extra dev --extra mlx
```

## 2. Pick a checkpoint

| `qwen3_model`                                            | Size    | Voices                                         |
| :------------------------------------------------------- | :------ | :--------------------------------------------- |
| `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16` (default)  | ~4.5GB  | Clones the `reference` voice. No presets; `GET /voices` returns `default`. |
| `mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16`            | ~2.4GB  | The same, faster than real time. |
| `mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16`     |         | Preset speakers (`Ryan`, `Aiden`, …). No cloning. |

## 3. Start the server on Qwen3

```sh
YAPPR_TTS_BACKEND=qwen3 uv run python server.py
```

or make it permanent:

```toml
# $XDG_CONFIG_HOME/yappr/config.toml (default ~/.config/yappr/config.toml)
tts_backend = "qwen3"
```

`GET /health` should now show `"tts_backend": "qwen3"` and
`"cloning": true` (Base checkpoint).

## 4. Clone a voice

The quickest way is **Clone** in [Studio](@/commands/studio.md): record, trim,
correct the transcript and save. To use the HTTP API instead, follow the steps
below.

Record 5–10 seconds of clean speech and write down exactly what was said.
Then pass both as `reference`:

```sh
curl -s http://127.0.0.1:8000/synthesize \
  -H 'content-type: application/json' \
  -d '{
    "text": "This is my cloned voice reading new text.",
    "reference": {
      "audio_path": "/Users/me/voice/ref.wav",
      "transcript": "The exact words spoken in the reference clip."
    }
  }' -o cloned.wav
```

`audio_path` is read by the server, so it must be an absolute path on the
server's machine. Without a `reference`, the Base model picks a voice itself.

## Tuning

These settings go in `config.toml` (or `YAPPR_*` env vars):

| Setting             | Default   | Meaning                                                    |
| :------------------ | :-------- | :--------------------------------------------------------- |
| `qwen3_lang`        | `english` | Language. mlx-audio's `auto` guesses it per clip and bends the intonation. |
| `qwen3_temperature` | `0.6`     | Sampling temperature. Lower values vary less.              |
| `qwen3_seed`        | `0`       | Reseeded before every generation, so a re-render repeats. Unset for random. |
| `qwen3_instruct`    | unset     | Style instruction for CustomVoice checkpoints, e.g. `"Calm, clear narration at an even pace."`. Base ignores it. |

## Trade-offs

- `speed` is ignored.
- On an M-series Mac, the default 1.7B renders at about 1.2x real time and
  0.6B at about 0.8x real time. Kokoro is faster.
- Streaming through the [ElevenLabs `/stream` route](@/server/elevenlabs.md#streaming)
  yields about 0.5 s pieces, with the first byte in about 1.2 s on 1.7B (0.8 s
  on 0.6B), so a 1.7B stream can have gaps. That route
  takes no `reference`, so on the Base checkpoint it streams the default voice,
  not your clone.

## Cloning on the CPU

Kyutai Pocket TTS (`tts_backend = "pocket"`) can also clone from a `reference`
clip, but only when its gated cloning weights download: accept the terms on
Hugging Face and set `HF_TOKEN`. See
[Swapping the TTS engine](@/server/running.md#swapping-the-tts-engine).
