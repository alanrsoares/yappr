# AGENTS.md

> **Unified context for AI agents**  
> How Yappr is built, where things live, and how to run or change it safely.

## 1. Project overview

**Yappr** is a local-first voice server plus a headless CLI. A **Python FastAPI** server runs **Kokoro TTS** (or Qwen3-TTS / Kyutai Pocket TTS / Ming-3.0-tts / Breeze TTS 2) and **Whisper STT** (or Parakeet) and also exposes an **ElevenLabs-compatible** TTS API. A small **TypeScript SDK** and CLI talk to it. Chat uses **Ollama** and/or **OpenRouter** with optional **MCP** tools (config cascade: `$YAPPR_MCP_CONFIG` → `~/.config/yappr/mcp.json` → `~/.cursor/mcp.json`; resolved in `packages/sdk/src/paths.ts`).

`yappr studio` serves a local web page; any other ElevenLabs client is also a front end. The repo is a **Bun workspace monorepo**:

- **`apps/cli/`** — headless CLI (`setup`, `doctor`, `service`, `logs`, `serve`, `speak`, `transcribe`, `chat`, `voice`, `voices`, `devices`, `scribe`, `book`), configured by flags and env.
- **`apps/studio/`** — Yappr Studio: Bun server (page bundle, `/api/*` proxy, job events) and React page to speak, clone and design voices. Read `PRODUCT.md` and `DESIGN.md` there before you change its look.
- **`packages/sdk/`** — Speech client (HTTP to the server, zod wire contract), MCP tools, MCP path cascade. Private workspace package `@yappr/sdk`.
- **`packages/lib/`** — shared utilities (`Result` helpers, narration text). Private workspace package `@yappr/lib`.
- **`python/`** — FastAPI inference server (see `python/README.md`).
- **Wire contract**: `bun run openapi:export` regenerates `openapi.json` from the Python app; `packages/sdk/src/schemas.test.ts` checks the Speech client's zod schemas against it.

## 2. Tech stack

This repo is **Bun-first**: TypeScript runs on **Bun**, not Node, for installs, scripts, tests, and the CLI.

- **Runtime**: **Bun** only for TS execution, installs, and tests — use **`bun`**, **`bun run`**, **`bun test`**, **`bunx`**. Do not add npm/yarn/pnpm workflows or assume a Node-only runtime for project commands.
- **Bun APIs (prefer these)**: **`Bun.file`** / **`Bun.write`** for file I/O, **`Bun.$`** (or **`spawn` from `"bun"`**) for subprocesses — see [Bun docs](https://bun.sh/docs). Bun loads `.env` in the project root automatically; **do not add `dotenv`** on the Bun side.
- **Node compatibility**: Use **`node:`** imports (`node:fs`, `node:path`, …) only when there is no good Bun-native substitute.
- **Errors**: `@onrails/result` (`ResultAsync` at IO boundaries, `tryAsync` to lift promises) with tagged errors (`TaggedError<K>` / `tagError` from `@yappr/lib/result`). Unwrap only at the CLI edge. `@onrails/pattern` `match` for closed unions. `@onrails/biome-plugin` enforces the boundaries (see ADR 0003).
- **Lint / format**: Biome (`bun run lint`, `bun run format`); `bun run check` is the CI gate. `bun run deadcode` runs knip.
- **Python**: 3.11+, FastAPI, **uv** for env + deps (`uv sync --extra dev`, `uv run …`) in `python/` — `uv.lock` is committed. See that package's README and `pyproject.toml`.

## 3. Repository layout

| Path                | Role                                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/cli/src/`     | CLI entry (`index.ts`), `serve` (`serve.ts`), Local Breeze (`breeze.ts`), Local audio (`local-audio.ts`), Voice session (`voice.ts`), `scribe.ts`, Audiobook (`book.ts`, `epub.ts`), `services/yappr/chat` (Chat provider, chat turn). |
| `packages/sdk/src/` | Speech client (`speech.ts`, `schemas.ts`), MCP tools (`mcp.ts`), MCP path cascade (`paths.ts`), Server settings (`server-settings.ts`), `config.toml` (`config.ts`).                                                                   |
| `packages/lib/src/` | Shared utilities (`result.ts`, `narration-text.ts`).                                                                                                                                                                                   |
| `python/`           | FastAPI server, Speech module, Narration policy (`narration.py`), Codec, engine ports/adapters (Kokoro, Qwen3, Pocket, Ming, Breeze, Whisper, Parakeet), ElevenLabs-compatible routes, CPU `Dockerfile`, pytest suite.                 |
| `openapi.json`      | Exported schema; source of truth is the Python OpenAPI export.                                                                                                                                                                         |

**Imports in TS**:

- **Intra-package**: relative imports with **`.js` extensions** for ESM (e.g. `import x from "./audio.js"`).
- **Cross-package**: use workspace package imports — `@yappr/lib/result`, `@yappr/sdk/paths`, `@yappr/sdk/mcp`, etc. (no `.js` extension; the package `exports` map points at `.ts` source.)

## 4. Commands

```bash
bun install              # Dependencies
yappr setup              # Python env (+ backend extras), macOS LaunchAgent, health wait, then doctor
yappr doctor [--json]    # Check every setup requirement; exits 1 on failure (--deep: speak and transcribe too)
yappr service install    # (Re)start the macOS LaunchAgent (uninstall removes it)
yappr logs               # Follow ~/.yappr/yappr.log (-n <lines>, --no-follow)
bun run check            # Biome + typecheck + bun test (CI gate)
bun run check:py         # ruff + mypy + pytest in python/

yappr serve              # Python inference server (see python/README.md)
yappr voice              # Push-to-talk voice loop: mic → STT → LLM → TTS
yappr speak "text"        # One-shot TTS
yappr transcribe         # Record until Enter, print the transcript
yappr chat "query"        # One-shot chat
yappr voices             # List TTS voices
yappr devices            # List mic indexes for --device
yappr studio             # Web page: speak, clone and design voices (--port, --no-open)
yappr scribe             # Meeting notes: chunked transcript + summary (--out)
yappr book <file>        # Audiobook: Markdown/text/EPUB → .m4b with chapters (--out, --voice, --ref)
bun run openapi:export   # Regenerate TS types from Python OpenAPI
bun run config:schema    # Regenerate config.schema.json (config.toml autocomplete)
```

CLI flags: `--voice`, `--speed`, `--model`, `--provider ollama|openrouter`, `--device <mic id>`, `--out <file>`. `speak` reads piped stdin when no text is given; `chat` appends it to the prompt. `yappr serve` runs the server in the foreground; `cd apps/cli && bun link` puts `yappr` on PATH (without it, use `bun run <command>` from the root). Env: `YAPPR_SERVER_URL`, `OLLAMA_HOST`, `OPENROUTER_API_KEY`, `YAPPR_MCP_CONFIG`. Defaults: `~/.config/yappr/config.toml` (server keys top-level, CLI defaults in `[cli]`; read through `packages/sdk/src/server-settings.ts` and `python/config.py`).

## 5. Conventions

- **Functions**: Prefer **terse arrow functions** when the whole body is a single expression (use implicit `return`). Use a **named `function`** when you need a block (multiple statements, locals, or branching). Omit **explicit return types** unless the return is not obviously a primitive (or public API stability demands it).
- **Finite branching**: Prefer **`Record<K, () => …>`** (or **`Map`**) for closed sets of modes (e.g. the CLI `COMMANDS` table).
- **Secrets**: Never commit real API keys or `.env`; the OpenRouter key comes from env.

## 6. Git

Use **Conventional Commits** (e.g. `feat(cli): …`, `fix(python): …`, `refactor(cli): …`). release-please reads them to version `apps/cli`, `packages/sdk`, `packages/lib` and `python` separately (`release-please-config.json`); do not bump versions by hand. Run typecheck and lint for TS changes; run Python tests when touching `python/`.

## Agent skills

### Issue tracker

Issues and PRDs live as GitHub issues in `alanrsoares/yappr`, managed via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical triage roles map 1:1 to label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` + `docs/adr/` at repo root. See `docs/agents/domain.md`.
