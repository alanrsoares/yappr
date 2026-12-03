# Yappr domain context

## Terms

**Local audio**: The CLI module that owns all audio subprocess work on the user's machine: one-shot capture, gapless segment capture, input device listing and playback. It holds the platform table (macOS: avfoundation + `afplay`; Linux: ffmpeg `pulse` + `aplay`) and fails with one clear error on any other platform. It checks the platform only when capture or playback runs, so other commands still work everywhere. One-shot capture returns the recorded WAV and playback takes WAV bytes; callers never handle its temp files. It keeps them in a per-run directory under the OS temp dir and removes it on exit. `--device` is always the id that `yappr devices` prints: the avfoundation index on macOS, the pulse source id on Linux. Without `--device`, macOS uses index 0 and Linux uses the pulse `default` source. An unknown id fails; it never falls back to another device.

**Scribe chunks**: The audio chunks of one scribe run. They live in their own directory under the OS temp dir, outside the Local audio per-run directory, so exit and Ctrl+C never delete them. Scribe removes the directory only when every chunk was transcribed.

**Speech client**: The SDK module that talks to the Yappr server over HTTP: synthesize, transcribe and list voices. There is one backend (the Yappr server). A second backend comes back only together with a CLI selector.

**Chat provider**: The CLI module that turns `--provider`, `--model` and env into a ready chat adapter. Each provider owns its default model and its required credential. Ollama defaults to `qwen2.5:14b`. OpenRouter has no default model and needs `OPENROUTER_API_KEY`. The CLI resolves the Chat provider once when a command starts, before mic capture, transcription or MCP startup, so a bad flag or missing key fails first. A blank `OLLAMA_HOST` counts as unset.

**MCP tools**: The SDK module that turns the MCP config into tools for a chat turn. The CLI opens it once per command, and only for commands that chat with tools (`chat`, `voice`); scribe's summary never starts an MCP server. It connects every server at once. A server that fails to connect is reported once on stderr and costs no other server. When two servers have a tool with the same name, the first server in the config keeps it, and the second one's tool is skipped and reported. A missing config means no tools; an invalid config fails the command.

**Chat turn**: One call to `chat()`: prior messages plus the new prompt, the system prompts and the MCP tools go to the resolved Chat provider, and the streamed reply comes back as text. With tools, the agent loop is capped at 8 iterations; without tools, the turn is single-shot.

**Voice session**: The CLI push-to-talk loop (`yappr voice`). It owns the conversation history, the voice system prompt, the "heard nothing" skip and narration (markdown to speakable prose). Any failure ends the session.

**Voice resolution**: The single server-side rule that maps a requested voice id to one the active engine accepts, before the engine runs. Matching is case-insensitive. No voice, or an unknown voice, resolves to the engine's default voice, and an unknown id logs a warning, except on engines without named voices (Qwen3 Base). Adapters always receive a resolved voice id. Clients learn the default from the `default` field of `GET /voices`; they never hard-code a voice id.

**Speech module**: The server module (`python/speech.py`) between the HTTP routes and the TTS engines. It applies Voice resolution and drops what the engine does not advertise: speed becomes 1.0 without `features.speed`, and the reference is dropped without `features.cloning`. It then encodes through the Codec. Routes only translate the wire format and map errors to HTTP status codes. A new TTS route calls the Speech module and adds no policy of its own.

**Codec**: The server module (`python/codec.py`) that owns all audio byte work. It decodes uploads to mono float samples at the rate an STT engine wants, and encodes TTS samples to WAV, raw PCM or MP3. Every downsample is low-passed first, so nothing aliases. TTS engines return float samples and never encode. Each response is encoded exactly once.
