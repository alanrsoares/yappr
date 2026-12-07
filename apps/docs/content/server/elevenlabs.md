+++
title = "ElevenLabs-compatible API"
description = "Point any ElevenLabs client at the local server: same routes, output formats and streaming."
weight = 3

[extra]
icon = "elevenlabs"
usage = "base URL: http://127.0.0.1:8000"
+++

Yappr has no UI of its own: any ElevenLabs client can be the front end. Set
the client's base URL to `http://127.0.0.1:8000` and keep everything else.
ElevenLabs voice IDs the server doesn't know fall back to the engine's default
voice, so pick an ID from `GET /v1/voices` when you want a specific one.

| Method | Path                                    | Purpose                              |
| :----- | :-------------------------------------- | :----------------------------------- |
| `POST` | `/v1/text-to-speech/{voice_id}`         | Render the whole clip, then respond. |
| `POST` | `/v1/text-to-speech/{voice_id}/stream`  | Send audio as the engine renders it. |
| `GET`  | `/v1/voices`                            | `{"voices": [{"voice_id", "name"}]}` |

## Text to speech

```sh
curl -s 'http://127.0.0.1:8000/v1/text-to-speech/af_sky?output_format=mp3_44100_128' \
  -H 'content-type: application/json' \
  -d '{"text": "Hello from yappr.", "model_id": "eleven_multilingual_v2"}' \
  -o hello.mp3
```

- `voice_id` is an engine voice such as `af_sky` (see `GET /v1/voices`).
- `model_id` and the `xi-api-key` header are accepted and ignored.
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
normal 4xx/5xx; a failure after that ends the stream early.

```sh
curl -sN 'http://127.0.0.1:8000/v1/text-to-speech/af_sky/stream?output_format=pcm_24000' \
  -H 'content-type: application/json' \
  -d '{"text": "Streaming straight to the speakers."}' \
  | play -t raw -r 24000 -e signed -b 16 -c 1 -
```

(`play` comes with `sox`.)
