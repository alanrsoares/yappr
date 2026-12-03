# Contributing to Yappr

## Development setup

Yappr has a Bun/TypeScript side and a Python side.

### Prerequisites

- [Bun](https://bun.sh/)
- [uv](https://docs.astral.sh/uv/) (Python env + dependency manager)
- Python 3.11+ (uv will fetch one if your system lacks it)
- `sox`, `ffmpeg`, `espeak-ng`, `ollama` (Homebrew); on Linux also `pactl` and `aplay`

### 1. TypeScript Setup

```bash
bun install
```

### 2. Python Setup

```bash
cd python
uv sync --extra dev     # creates .venv, installs from uv.lock
```

All Python commands below should be prefixed with `uv run` (e.g. `uv run pytest`) so they target the project's `.venv` without manual activation. See [`python/README.md`](python/README.md) for the full toolchain.

## Checks

All checks must pass before you open a PR.

### TypeScript

```bash
bun run check           # Format check, lint, typecheck, and Bun tests
bun run deadcode        # Advisory Knip scan for unused files/deps/exports
bun run deadcode:strict # Same scan, but exits non-zero on findings
```

### Python

```bash
bun run check:py        # ruff lint + format check + mypy + pytest (same as CI)
```

## Workflow

1. **Fork** the repository.
2. **Create a branch** for your feature or bugfix.
3. **Write tests** for your changes.
4. **Ensure CI passes** locally.
5. **Open a pull request.** Use a Conventional Commits title.

## License

Contributions are licensed under the MIT License.
