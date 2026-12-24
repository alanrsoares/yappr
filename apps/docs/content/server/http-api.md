+++
title = "HTTP API"
description = "Native endpoints: /health, /voices, /synthesize, /transcribe and /shutdown."
weight = 2

[extra]
icon = "http-api"
+++

These are the endpoints the yappr CLI uses. The full schema is in
[`openapi.json`](https://github.com/alanrsoares/yappr/blob/main/openapi.json),
and a running server serves interactive docs at `/docs`.

When the server sets `api_key`, every route except `/health` and the API docs
needs it, as `xi-api-key: <key>` or `Authorization: Bearer <key>`. Without it
the server returns `401`. See [API key](@/server/running.md#api-key).

| Method | Path          | Purpose                                         |
| :----- | :------------ | :---------------------------------------------- |
| `GET`  | `/health`     | Engine status, bound backends, TTS features.    |
| `GET`  | `/voices`     | Voice ids of the active TTS engine and its default. |
| `POST` | `/synthesize` | Text to WAV.                                    |
| `POST` | `/transcribe` | Audio upload to text.                           |
| `POST` | `/shutdown`   | Hard-exit the process.                          |

## GET /voices

```sh
curl -s http://127.0.0.1:8000/voices
```

```json
{ "voices": ["af_aoede", "af_heart", "af_sky", "…"], "default": "af_aoede" }
```

Engines without a named catalog (`tts_features.named_voices` false) return a
single sentinel id.

## POST /synthesize

Returns `audio/wav`.

```sh
curl -s http://127.0.0.1:8000/synthesize \
  -H 'content-type: application/json' \
  -d '{"text": "Hello there.", "voice": "af_sky", "speed": 1.1}' \
  -o hello.wav
```

| Field       | Type   | Meaning                                                                 |
| :---------- | :----- | :---------------------------------------------------------------------- |
| `text`      | string | Required. Plain text to speak.                                          |
| `voice`     | string | Voice id: an engine voice, matched case-insensitively, or a saved voice on an engine that clones. Missing or unknown ids use the default. |
| `speed`     | number | Rate multiplier, default `1.0`. Ignored when `tts_features.speed` is false. |
| `reference` | object | `{ "audio_path", "transcript" }` for voice cloning. Ignored unless `tts_features.cloning` is true. |
| `design`    | string | A voice described in words, 1–500 characters, e.g. `"A warm, unhurried older woman."` Used only when `tts_features.design` is true (Breeze), but the length is checked on every engine (422 when out of range). A `reference` wins over it. |

`reference.audio_path` is a path on the server's filesystem, so the client
and server must share a machine.

The server applies its [narration settings](@/server/running.md#narration)
(respellings, trim, pace, loudness) before it encodes the WAV.

## POST /transcribe

Multipart upload with a `file` field. Returns JSON.

```sh
curl -s http://127.0.0.1:8000/transcribe -F file=@hello.wav
```

```json
{ "text": "Hello there.", "language": "en", "probability": 0.99 }
```

To label speakers, turn on [`stt_diarize`](@/server/running.md#speaker-labels)
and send a `speakers` field: `[]` for a new recording.

```sh
curl -s http://127.0.0.1:8000/transcribe -F file=@chunk-0.wav -F 'speakers=[]'
```

The response also has `segments` (`speaker` from 1, `start` and `end` in
seconds, `text`) and `speakers`, one voiceprint per speaker so far. Send that
array back as `speakers` with the next chunk and the numbers stay the same. The
server keeps nothing between requests. A voiceprint identifies a person's voice,
so treat it as personal data. With `stt_diarize` off, the field is ignored. `422`
when it is malformed.

Returns `503` when STT is unavailable.

## POST /shutdown

Schedules an immediate `os._exit(0)` after the response flushes. Use it when a
native generation has wedged `Ctrl+C`.

```sh
curl -XPOST http://127.0.0.1:8000/shutdown
```

Without `api_key`, `/shutdown` has no authentication: anyone who can reach
the server can stop it. Keep the server on loopback, or set an
[API key](@/server/running.md#api-key).

Synthesis runs on the server's event loop, so a wedged generation can also
stop it from accepting the request, and `curl` hangs. Kill the process
instead:

```sh
lsof -ti :8000 | xargs -r kill -9
```

## TypeScript client

`@yappr/sdk/speech` wraps `/health`, `/voices`, `/synthesize` and
`/transcribe` with zod-validated responses and `ResultAsync` errors. Its
`apiKey` option sends the key as `xi-api-key`. It has
no shutdown method; call `/shutdown` over plain HTTP. It is a private workspace package; the CLI is its
reference user.
