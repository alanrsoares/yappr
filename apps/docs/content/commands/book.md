+++
title = "book"
description = "Audiobooks: narrate a Markdown, text or EPUB file into an M4B with chapter markers."
weight = 6

[extra]
icon = "book"
example = "yappr book alice.epub"
usage = "yappr book <file> [--out <file>] [--voice <id>] [--design <text>] [--ref <wav> --ref-text <text>]"
+++

`book` narrates a Markdown, plain-text or EPUB file into an `.m4b` audiobook
with one chapter marker per chapter. `.m4a` and `.mp3` outputs work too. It
needs `ffmpeg` on `PATH` and checks for it before it renders anything.

```sh
yappr book novel.epub                       # → novel.m4b, engine default voice
yappr book story.md --voice narrator        # a Breeze design voice from [breeze_voices]
yappr book alice.epub --design "A warm, unhurried older woman with a soft British accent."
yappr book story.md --ref ~/me.wav --ref-text "Exact words in the clip." -o story.mp3
```

## Chapters

- **Markdown and text:** the shallowest heading level splits chapters. A
  single top heading above deeper ones is the book title.
- **EPUB (2 or 3):** chapters follow the spine. The table of contents,
  non-linear items and documents with no text are skipped.
- **Project Gutenberg:** the license header and footer are skipped.

## Resume and cache

The text is split into chunks of whole sentences, about 400 characters each.
A single sentence longer than 400 characters stays whole as one chunk.
Each chunk is rendered once and kept in `~/.yappr/books/<name>-<hash>/`, so a
rerun after a failure or **Ctrl+C** resumes, and an edit to the book renders
only the chunks whose text changed.

The cache key covers the engine, the voice and the flags, but not the
server's settings. After you change a named voice's design, a
`[pronunciations]` entry, the narration settings or the model checkpoint,
delete the book's cache folder to render it again. The key holds the `--ref`
path, not the file contents: if you replace the WAV at the same path, delete
the cache folder too.

## Flags

| Flag            | Meaning                                                                   |
| :-------------- | :------------------------------------------------------------------------ |
| `-o, --out`     | Output `.m4b`, `.m4a` or `.mp3`. Defaults to `<name>.m4b`.                |
| `-v, --voice`   | TTS voice id, e.g. a Breeze voice from `breeze_voices`.                   |
| `-s, --speed`   | Speech speed multiplier, where the engine supports it.                    |
| `--design`      | Describe the narrator in words. Needs an engine with `tts_features.design` (Breeze). |
| `--ref`         | Reference WAV to clone the narrator from. Needs `tts_features.cloning`.   |
| `--ref-text`    | Exact transcript of the `--ref` clip. Required with `--ref`.              |

`--design` and `--ref` cannot be used together.

The CLI sends the `--ref` path, not the file. The server reads it from its own
filesystem, so with a remote `YAPPR_SERVER_URL` the WAV must exist at the same
absolute path on the server.

## Choosing an engine

For one narrator across the whole book, use Qwen3 Base or Breeze: both clone
a seeded anchor clip, so the voice stays the same between chunks and between
runs. Qwen3 1.7B renders a book in about the length of the audio on an Apple
silicon Mac. Breeze can design the voice from `--design`, but it is slower,
and its weights are for non-commercial use only. To get a designed voice at
Qwen3's speed, render a short Breeze clip with `--design`, then pass it to
Qwen3 as `--ref` with its exact transcript.

Set `loudness_lufs` (about `-19`) in `config.toml` so every chunk has the same
loudness. See [Narration](@/server/running.md#narration).
