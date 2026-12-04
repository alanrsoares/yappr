import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isErr, unwrapOk } from "@onrails/result";
import { z } from "zod";

import {
  type ChatTool,
  McpConfigSchema,
  McpServerConfigSchema,
  type McpTransports,
  openMcpTools,
} from "./mcp.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function configFile(content: unknown): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), "yappr-mcp-test-"));
  dirs.push(dir);
  const file = path.join(dir, "mcp.json");
  await Bun.write(
    file,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return file;
}

/** A real MCP server over an in-memory link; returns the client end. */
async function server(tools: Record<string, () => Promise<string>>) {
  const s = new McpServer({ name: "fake", version: "1.0.0" });
  for (const [name, run] of Object.entries(tools)) {
    s.registerTool(name, { inputSchema: { q: z.string() } }, async () => ({
      content: [{ type: "text", text: await run() }],
    }));
  }
  const [client, end] = InMemoryTransport.createLinkedPair();
  await s.connect(end);
  return client;
}

const failing = (error: Error): Transport => ({
  start: () => Promise.reject(error),
  send: async () => {},
  close: async () => {},
});

function transports(
  byKey: Record<string, Transport>,
): McpTransports & { used: string[] } {
  const used: string[] = [];
  const pick = (key: string) => {
    used.push(key);
    const t = byKey[key];
    if (!t) throw new Error(`no transport for ${key}`);
    return t;
  };
  return {
    used,
    stdio: (c) => pick(`stdio:${c.command}`),
    streamableHttp: (u) => pick(`http:${u.host}`),
    sse: (u) => pick(`sse:${u.host}`),
  };
}

const call = (tool: ChatTool | undefined) =>
  (tool as { execute: (a: unknown) => Promise<unknown> }).execute({ q: "x" });

describe("openMcpTools", () => {
  test("a missing config gives no tools", async () => {
    const mcp = unwrapOk(await openMcpTools("/nonexistent/mcp.json"));
    expect(mcp.tools).toEqual([]);
    expect(mcp.failures).toEqual([]);
  });

  test("an invalid config is an McpError", async () => {
    const r = await openMcpTools(await configFile({ servers: {} }));
    expect(isErr(r) && r.error.kind).toBe("McpError");
    const json = await openMcpTools(await configFile("{nope"));
    expect(isErr(json) && json.error.kind).toBe("McpError");
  });

  test("exposes tools of every server and calls through", async () => {
    const t = transports({
      "stdio:fs": await server({ read: async () => "file" }),
      "http:gh.test": await server({ issues: async () => "42" }),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({
          mcpServers: {
            fs: { command: "fs" },
            gh: { url: "http://gh.test/mcp" },
          },
        }),
        { transports: t },
      ),
    );
    expect(mcp.tools.map((x) => x.name)).toEqual(["read", "issues"]);
    expect(mcp.failures).toEqual([]);
    expect(await call(mcp.tools[1])).toEqual([{ type: "text", text: "42" }]);
    await mcp.close();
    await mcp.close();
  });

  test("keeps the first server's tool on a name clash and reports the other", async () => {
    const t = transports({
      "stdio:a": await server({ search: async () => "from a" }),
      "stdio:b": await server({ search: async () => "from b" }),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({
          mcpServers: { a: { command: "a" }, b: { command: "b" } },
        }),
        { transports: t },
      ),
    );
    expect(mcp.tools).toHaveLength(1);
    expect(await call(mcp.tools[0])).toEqual([
      { type: "text", text: "from a" },
    ]);
    expect(mcp.failures).toEqual([
      { server: "b", message: "Tool search skipped: a already provides it" },
    ]);
    await mcp.close();
  });

  test("an empty server key still owns its tool on a name clash", async () => {
    const t = transports({
      "stdio:a": await server({ search: async () => "from a" }),
      "stdio:b": await server({ search: async () => "from b" }),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({
          mcpServers: { "": { command: "a" }, b: { command: "b" } },
        }),
        { transports: t },
      ),
    );
    expect(mcp.tools).toHaveLength(1);
    expect(await call(mcp.tools[0])).toEqual([
      { type: "text", text: "from a" },
    ]);
    expect(mcp.failures).toEqual([
      { server: "b", message: "Tool search skipped:  already provides it" },
    ]);
    await mcp.close();
  });

  test("a server that fails to connect is a failure, not an error", async () => {
    const enoent = Object.assign(new Error("spawn x ENOENT"), {
      code: "ENOENT",
    });
    const t = transports({
      "stdio:missing": failing(enoent),
      "stdio:ok": await server({ ping: async () => "pong" }),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({
          mcpServers: {
            missing: { command: "missing" },
            nothing: {},
            ok: { command: "ok" },
          },
        }),
        { transports: t },
      ),
    );
    expect(mcp.tools.map((x) => x.name)).toEqual(["ping"]);
    expect(mcp.failures).toEqual([
      { server: "missing", message: "Command not found" },
      { server: "nothing", message: "Needs a command or a url" },
    ]);
    await mcp.close();
  });

  test("falls back to SSE when Streamable HTTP answers 4xx", async () => {
    const t = transports({
      "http:old.test": failing(new StreamableHTTPError(404, "Not Found")),
      "sse:old.test": await server({ ping: async () => "pong" }),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({ mcpServers: { old: { url: "http://old.test" } } }),
        { transports: t },
      ),
    );
    expect(t.used).toEqual(["http:old.test", "sse:old.test"]);
    expect(mcp.tools.map((x) => x.name)).toEqual(["ping"]);
    await mcp.close();
  });

  test("does not fall back to SSE on a 5xx", async () => {
    const t = transports({
      "http:down.test": failing(new StreamableHTTPError(503, "Unavailable")),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({ mcpServers: { down: { url: "http://down.test" } } }),
        { transports: t },
      ),
    );
    expect(t.used).toEqual(["http:down.test"]);
    expect(mcp.failures).toHaveLength(1);
  });

  test("a tool call past the server timeout fails with a clear message", async () => {
    const t = transports({
      "stdio:slow": await server({ wait: () => new Promise(() => {}) }),
    });
    const mcp = unwrapOk(
      await openMcpTools(
        await configFile({
          mcpServers: { slow: { command: "slow", timeoutMs: 20 } },
        }),
        { transports: t },
      ),
    );
    await expect(call(mcp.tools[0])).rejects.toThrow(
      "MCP tool 'wait' on server 'slow' timed out after 20ms",
    );
    await mcp.close();
  });
});

describe("McpServerConfigSchema", () => {
  test("accepts a stdio server with optional timeoutMs", () => {
    const parsed = McpServerConfigSchema.parse({
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      timeoutMs: 5000,
    });
    expect(parsed.timeoutMs).toBe(5000);
  });

  test.each([0, -1, 1.5])("rejects timeoutMs %p", (timeoutMs) => {
    expect(() =>
      McpServerConfigSchema.parse({ command: "x", timeoutMs }),
    ).toThrow();
  });

  test("rejects missing mcpServers", () => {
    expect(() => McpConfigSchema.parse({})).toThrow();
  });
});
