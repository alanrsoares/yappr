+++
title = "ElevenLabs-compatible API"
description = "Point any ElevenLabs client at the local server: same routes, output formats, streaming, dialogue, voice cloning and speech to text."
weight = 3

[extra]
icon = "elevenlabs"
usage = "base URL: http://127.0.0.1:8000"
+++

Any ElevenLabs client can be a front end for yappr, next to its own
[Studio](../../commands/studio/). Set
the client's base URL to `http://127.0.0.1:8000` and keep everything else.
ElevenLabs voice IDs the server doesn't know fall back to the engine's default
voice, so pick an ID from `GET /v1/voices` when you want a specific one.

| Method | Path                                    | Purpose                              |
| :----- | :-------------------------------------- | :----------------------------------- |
| `POST` | `/v1/text-to-speech/{voice_id}`         | Render the whole clip, then respond. |
| `POST` | `/v1/text-to-speech/{voice_id}/stream`  | Send audio as the engine renders it. |
| `POST` | `/v1/text-to-speech/{voice_id}/with-timestamps` | Audio plus the time of each character. |
| `POST` | `/v1/text-to-dialogue`                  | Several voices in one clip.          |
| `GET`  | `/v1/voices`                            | `{"voices": [{"voice_id", "name"}]}` |
| `POST` | `/v1/speech-to-text`                    | Transcribe an audio upload.          |
| `POST` | `/v1/forced-alignment`                  | Find when each word of a text is spoken. |
| `POST` | `/v1/voices/add`                        | Clone a voice from an audio sample.  |
| `DELETE` | `/v1/voices/{voice_id}`             | Delete an added voice.               |

## Text to speech

```sh
curl -s 'http://127.0.0.1:8000/v1/text-to-speech/af_sky?output_format=mp3_44100_128' \
  -H 'content-type: application/json' \
  -d '{"text": "Hello from yappr.", "model_id": "eleven_multilingual_v2"}' \
  -o hello.mp3
```

- `voice_id` is an engine voice such as `af_sky` (see `GET /v1/voices`).
- `model_id` is accepted and ignored.
- The `xi-api-key` header is checked only when the server sets
  [`api_key`](@/server/running.md#api-key). Set the client's API key to that
  value. Without `api_key`, the header is ignored.
- `voice_settings.speed` maps to the engine speed. Engines without speed
  control (Qwen3) ignore it and render at 1.0.

## Output formats

Pass `output_format` as a query parameter. The default is `mp3_44100_128`, as
on ElevenLabs. Anything else returns `422`.

| Format         | Values                                                         |
| :------------- | :------------------------------------------------------------- |
| `pcm_<rate>`   | Raw s16le mono, no header. Rates: 8000, 16000, 22050, 24000, 44100, 48000. |
| `wav_<rate>`   | Same rates, with a WAV header.                                 |
| MP3            | `mp3_22050_32`, `mp3_24000_48`, `mp3_44100_32`, `mp3_44100_64`, `mp3_44100_96`, `mp3_44100_128`, `mp3_44100_192`. |

## Streaming

`/stream` takes the same body and formats and sends audio as the engine
renders it:

- **Qwen3-TTS:** pieces of about 0.5 s, first byte in about 0.5 s.
- **Kokoro:** one piece per text segment.

{{ <figure name="streaming" caption="Full render vs. streaming, Qwen3-TTS timings." /> }}

Streams render one at a time. An error before the first piece returns a
normal 4xx/5xx; a failure after that ends the stream early. A stream gets the
[pronunciations](@/server/running.md#narration) but no trim, pace or loudness.

```sh
curl -sN 'http://127.0.0.1:8000/v1/text-to-speech/af_sky/stream?output_format=pcm_24000' \
  -H 'content-type: application/json' \
  -d '{"text": "Streaming straight to the speakers."}' \
  | play -t raw -r 24000 -e signed -b 16 -c 1 -
```

(`play` comes with `sox`.)

## Timestamps

`POST /v1/text-to-speech/{voice_id}/with-timestamps` takes the same body,
voices and formats, and returns the audio base64-encoded in JSON with a timing
for each character:

```json
{
  "audio_base64": "…",
  "alignment": {
    "characters": ["H", "i"],
    "character_start_times_seconds": [0.0, 0.21],
    "character_end_times_seconds": [0.21, 0.42]
  },
  "normalized_alignment": { "…": "same as alignment" }
}
```

No TTS engine reports timings, so the loaded STT engine listens to the finished
clip. That adds the time of one transcription. Without an STT engine the
characters are spread evenly over the clip, so they drift around pauses.

To time audio that you already have, use [forced alignment](#forced-alignment).

## Text to dialogue

`POST /v1/text-to-dialogue` renders each turn in its own voice and returns one
clip. Each turn gets the same [narration](@/server/running.md#narration) as a
text-to-speech request. The turns are joined with a 0.3 s pause, and loudness
is set once over the whole clip.

```sh
curl -s 'http://127.0.0.1:8000/v1/text-to-dialogue?output_format=mp3_44100_128' \
  -H 'content-type: application/json' \
  -d '{"inputs": [
        {"text": "Is the server up?", "voice_id": "af_sky"},
        {"text": "It is, on port 8000.", "voice_id": "am_adam"}
      ]}' \
  -o dialogue.mp3
```

- `inputs` lists the turns in speaking order. Each has `text` and `voice_id`.
- `model_id` and other fields are accepted and ignored.
- `output_format` works as on text to speech, with the same default.
- Returns `422` for empty `inputs` or an unsupported format, `503` when TTS is
  not loaded, and `500` when a turn fails.

There is no streaming variant.

## Voice cloning

`POST /v1/voices/add` clones a voice from a short sample (5–10 s of clear
speech). It needs an engine that clones, such as the Qwen3-TTS Base checkpoints.

```sh
curl -s http://127.0.0.1:8000/v1/voices/add \
  -F name=Ada -F files=@ada.wav
```

```json
{ "voice_id": "3f9c0d1e2a4b5c6d7e8f", "requires_verification": false }
```

- The active STT engine transcribes the sample. The clip and its transcript are
  saved under `voices_dir` (default `~/.yappr/voices`).
- Use the `voice_id` on text to speech, `/stream` and text to dialogue.
  `GET /v1/voices` lists it after the engine's own voices.
- Only the first file in `files` is used. `description`, `labels` and
  `remove_background_noise` are accepted and ignored.
- Returns `422` when the engine can't clone or the sample is unreadable or has
  no speech, and `503` when TTS or STT is not loaded.
- `DELETE /v1/voices/{voice_id}` deletes an added voice and returns
  `{"status": "ok"}`. Any other id is a `404`.

## Speech to text

`POST /v1/speech-to-text` transcribes a multipart `file` upload with the active
STT engine.

```sh
curl -s http://127.0.0.1:8000/v1/speech-to-text \
  -F file=@clip.wav -F model_id=scribe_v1
```

```json
{
  "text": "Hello from yappr.",
  "language_code": "en",
  "language_probability": 0.98,
  "words": [
    { "text": "Hello", "type": "word", "start": 0.0, "end": 0.32 },
    { "text": " ", "type": "spacing", "start": 0.32, "end": 0.36 }
  ]
}
```

- `timestamps_granularity` is `word` (the default) or `none`, which leaves
  `words` empty. `character` is accepted and gives words.
- `words` has no `logprob`.
- `model_id` and other form fields are accepted and ignored.
- Returns `503` when STT is not loaded and `500` when transcription fails.

## Forced alignment

`POST /v1/forced-alignment` finds when each word and character of a text is
spoken in a recording. Use it for captions and highlighting.

```sh
curl -s http://127.0.0.1:8000/v1/forced-alignment \
  -F file=@clip.wav -F 'text=Hello from yappr.'
```

```json
{
  "characters": [{ "text": "H", "start": 0.0, "end": 0.06 }],
  "words": [{ "text": "Hello", "start": 0.0, "end": 0.32, "loss": 0.0 }],
  "loss": 0.0
}
```

- The active STT engine listens to the audio. The text keeps its own spelling,
  so `$3.50` stays one word however it is heard.
- `loss` is `0` for a word that was heard as written, and up to `1` for a word
  whose time is a guess between its neighbours.
- Returns `503` when STT is not loaded and `500` when transcription fails.
