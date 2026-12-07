+++
title = "chat"
description = "One-shot chat with Ollama or OpenRouter, streamed to stdout, with MCP tools."
weight = 3

[extra]
icon = "chat"
example = "bun run chat -- \"What is the capital of France?\""
usage = "bun run chat -- \"prompt\" [--provider ollama|openrouter] [--model <id>]"
+++

`chat` sends one prompt to a chat model and streams the reply to stdout. It
does not need the speech server.

```sh
bun run chat -- "What is the capital of France?" --model qwen2.5:14b
OPENROUTER_API_KEY=… bun run chat -- "Summarise RFC 9110" \
  --provider openrouter --model <openrouter-model-id>
```

Piped stdin is added after the prompt, so you can ask about a file or a diff:

```sh
git diff | yappr chat "Review this change"
```

## Flags

| Flag              | Meaning                                                            |
| :---------------- | :----------------------------------------------------------------- |
| `-p, --provider`  | `ollama` (default) or `openrouter`.                                |
| `-m, --model`     | Model id. Ollama defaults to `qwen2.5:14b`; OpenRouter needs one.  |

## Providers

| Provider     | Needs                                              | Data leaves the machine? |
| :----------- | :------------------------------------------------- | :----------------------- |
| `ollama`     | A running Ollama server (`OLLAMA_HOST` to point elsewhere) and a pulled model. | No, if Ollama runs locally. With `OLLAMA_HOST` set to another machine, chat messages go to that host. |
| `openrouter` | `OPENROUTER_API_KEY` and `--model`.                | Yes, the chat messages.  |

A bad provider, a missing model or a missing key fails before any network
work starts.

## Tools

`chat` connects every MCP server in your [MCP config](@/configuration.md#mcp-servers)
for the duration of the command. Servers that fail to connect are reported on
stderr and skipped. See [MCP tools in chat](@/guides/mcp-tools.md).
