# 3. Replace Effect with @onrails/result and @onrails/pattern

Date: 2026-12-03

## Status

Accepted. Supersedes [0001](0001-effect-migration.md).

## Context

ADR 0001 adopted Effect for `Scope`-managed MCP cleanup, `Layer` DI and
structured interruption, and accepted its cost because the desktop webview
needed `Layer`/`Scope`. The desktop app, `packages/db` and the Ink TUI are now
removed. What is left is a headless CLI and a small SDK of HTTP clients, where
every Effect is a single `tryPromise` run at once. No code uses `Layer`,
`Scope` or interruption.

## Decision

- Use `@onrails/result` for failure: `ResultAsync` at IO boundaries,
  `tryAsync` to lift promises, `asyncAfter` for sync-then-async steps.
- Errors are tagged objects, `TaggedError<K>` with `tagError(K)` from
  `@yappr/lib/result`, not `Data.TaggedError` classes.
- Use `@onrails/pattern` `match` for closed unions, in place of `ts-pattern`.
- Unwrap a `Result` only at the CLI edge (`run` in `apps/cli/src/index.ts`).
- Lint the boundaries with `@onrails/biome-plugin`. `no-unsafe-unwrap` does
  not apply to `*.test.ts`, where `unwrapOk` is the intended assertion helper.

## Consequences

- `effect` and `ts-pattern` are no longer dependencies.
- `ResultAsync` is eager: building one starts the work, where an `Effect` was
  lazy. Every call site runs its result at once, so behaviour is unchanged.
- MCP cleanup goes back to `try/finally` in `drainStream` and to `.finally`
  for the tool-call timer.
