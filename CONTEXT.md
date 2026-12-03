# Yappr domain context

## Terms

**Local audio**: The CLI module that owns all audio subprocess work on the user's machine: one-shot capture, gapless segment capture, input device listing and playback. It holds the platform table (macOS: avfoundation + `afplay`; Linux: ffmpeg `pulse` + `aplay`) and fails with one clear error on any other platform. It checks the platform only when capture or playback runs, so other commands still work everywhere. It keeps its temp files in a per-run directory under the OS temp dir and removes it on exit. `--device` is always the id that `yappr devices` prints: the avfoundation index on macOS, the pulse source id on Linux. Without `--device`, macOS uses index 0 and Linux uses the pulse `default` source. An unknown id fails; it never falls back to another device.

**Scribe chunks**: The audio chunks of one scribe run. They live in their own directory under the OS temp dir, outside the Local audio per-run directory, so exit and Ctrl+C never delete them. Scribe removes the directory only when every chunk was transcribed.

**Speech client**: The SDK module that talks to the Yappr server over HTTP: synthesize, transcribe and list voices. There is one backend (the Yappr server). A second backend comes back only together with a CLI selector.

**Chat provider**: The CLI module that turns `--provider`, `--model` and env into a ready chat adapter. Each provider owns its default model and its required credential. Ollama defaults to `qwen2.5:14b`. OpenRouter has no default model and needs `OPENROUTER_API_KEY`. The CLI resolves the Chat provider once when a command starts, before mic capture, transcription or MCP startup, so a bad flag or missing key fails first. A blank `OLLAMA_HOST` counts as unset.

**Voice resolution**: The single server-side rule that maps a requested voice id to one the active engine accepts, before the engine runs. Matching is case-insensitive. No voice, or an unknown voice, resolves to the engine's default voice, and an unknown id logs a warning, except on engines without named voices (Qwen3 Base). Adapters always receive a resolved voice id. Clients learn the default from the `default` field of `GET /voices`; they never hard-code a voice id.
