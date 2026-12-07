+++
title = "MCP tools in chat"
description = "Give chat and the voice loop tools from any MCP server, over stdio or HTTP."
weight = 3

[extra]
icon = "mcp-tools"
+++

[`chat`](@/commands/chat.md) and [`voice`](@/commands/voice.md) connect to
every MCP server in your config when the command starts and offer their tools
to the model. Ask "what's on my calendar today?" out loud and a calendar MCP
server can answer it.

{{ <figure name="mcp-cascade" caption="The first config file found wins." /> }}

## 1. Write the config

Yappr reads the first file that exists:

1. `$YAPPR_MCP_CONFIG`
2. `$XDG_CONFIG_HOME/yappr/mcp.json` (default `~/.config/yappr/mcp.json`)
3. `~/.cursor/mcp.json`

A non-empty `$YAPPR_MCP_CONFIG` always wins, even when its file doesn't
exist. In that case no tools load and no error is shown, so check the path.

The format is the common `mcpServers` map. Each entry has either a `command`
(stdio) or a `url` (Streamable HTTP, falling back to SSE):

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "bunx",
      "args": ["@modelcontextprotocol/server-filesystem", "/Users/me/notes"]
    },
    "remote": {
      "url": "https://example.com/mcp"
    }
  }
}
```

`env` adds environment variables for a stdio server on top of yours.

## 2. Pick a tool-calling model

The model has to support tool calling. With Ollama, `qwen2.5` works well:

```sh
ollama pull qwen2.5:14b
bun run chat -- "List the files in my notes folder" --model qwen2.5:14b
```

## 3. Talk to it

```sh
bun run voice -- --model qwen2.5:14b
```

Servers that fail to connect print `MCP <name>: <error>` on stderr. The rest
still load.

## Safety

MCP servers run with your permissions and can reach whatever they are
configured for. [`scribe`](@/commands/scribe.md) never loads tools, so a
meeting transcript can't trigger one.
