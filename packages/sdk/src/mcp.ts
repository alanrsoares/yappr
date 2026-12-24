import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type {
  CallToolResult,
  Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";
import {
  asyncAfter,
  errAsync,
  ResultAsync,
  tryAsync,
  trySync,
} from "@onrails/result";
import { type SchemaInput, type Tool, toolDefinition } from "@tanstack/ai";
import { type TaggedError, tagError } from "@yappr/lib/result";
import { z } from "zod";

import { resolveMcpConfigPath } from "./paths.js";

export const McpServerConfigSchema = z.object({
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().optional(),
  name: z.string().optional(),
  /** Per-server tool-call timeout in ms. Falls back to the default. */
  timeoutMs: z.number().int().positive().optional(),
});
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const McpConfigSchema = z.object({
  mcpServers: z.record(z.string(), McpServerConfigSchema),
});

/** The config file could not be read or is invalid. */
export type McpError = TaggedError<"McpError">;

const toMcpError = tagError("McpError");

export type ChatTool = Tool<SchemaInput, SchemaInput>;

/** How each server kind is reached; tests pass in-memory transports. */
export interface McpTransports {
  stdio: (config: McpServerConfig & { command: string }) => Transport;
  streamableHttp: (url: URL) => Transport;
  sse: (url: URL) => Transport;
}

const defaultTransports: McpTransports = {
  stdio: (config) => {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries({
      ...process.env,
      ...config.env,
    })) {
      if (value !== undefined) env[key] = value;
    }
    return new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env,
      stderr: "ignore",
    });
  },
  streamableHttp: (url) => new StreamableHTTPClientTransport(url),
  sse: (url) => new SSEClientTransport(url, { eventSourceInit: {} }),
};

/** A server that did not connect, or a tool skipped because another server already has its name. */
export interface McpFailure {
  server: string;
  message: string;
}

export interface McpTools {
  /** Tools of every connected server, ready for a chat turn. */
  tools: ChatTool[];
  failures: McpFailure[];
  /** Disconnect every server. Safe to call more than once. */
  close: () => Promise<void>;
}

export interface OpenMcpToolsOptions {
  transports?: McpTransports;
  defaultTimeoutMs?: number;
}

const DEFAULT_TOOL_CALL_TIMEOUT_MS = 30_000;

/**
 * Connect every server in the MCP config at once and expose their tools.
 * A missing config gives no tools; an unreadable or invalid one is an error.
 * A server that fails to connect is a failure, never an error, so one bad
 * server does not cost the others.
 */
export function openMcpTools(
  configPath: string = resolveMcpConfigPath(),
  {
    transports = defaultTransports,
    defaultTimeoutMs = DEFAULT_TOOL_CALL_TIMEOUT_MS,
  }: OpenMcpToolsOptions = {},
): ResultAsync<McpTools, McpError> {
  return readMcpServers(configPath).flatMap((servers) =>
    tryAsync(
      () => connectAll(servers, transports, defaultTimeoutMs),
      toMcpError,
    ),
  );
}

/** The servers an MCP config names. A missing config names none. */
export function readMcpServers(
  configPath: string,
): ResultAsync<Record<string, McpServerConfig>, McpError> {
  return tryAsync(async () => {
    const file = Bun.file(configPath);
    return (await file.exists()) ? await file.text() : null;
  }, toMcpError).flatMap((content) => {
    if (content === null) return ResultAsync.ok({});
    return asyncAfter(
      trySync(() => McpConfigSchema.safeParse(JSON.parse(content)), toMcpError),
      (parsed) =>
        parsed.success
          ? ResultAsync.ok(parsed.data.mcpServers)
          : errAsync(
              toMcpError(
                new Error(`Invalid MCP config: ${parsed.error.message}`),
              ),
            ),
    );
  });
}

async function connectAll(
  servers: Record<string, McpServerConfig>,
  transports: McpTransports,
  defaultTimeoutMs: number,
): Promise<McpTools> {
  const entries = Object.entries(servers);
  const settled = await Promise.allSettled(
    entries.map(([, config]) => connect(config, transports)),
  );
  const clients: Client[] = [];
  const tools: ChatTool[] = [];
  const failures: McpFailure[] = [];
  const owners = new Map<string, string>();

  // Config order, not connect order, decides which server keeps a shared tool name.
  settled.forEach((result, i) => {
    const [server, config] = entries[i] as [string, McpServerConfig];
    if (result.status === "rejected") {
      failures.push({ server, message: connectErrorMessage(result.reason) });
      return;
    }
    const { client, listed } = result.value;
    clients.push(client);
    const timeoutMs = config.timeoutMs ?? defaultTimeoutMs;
    for (const tool of listed) {
      const owner = owners.get(tool.name);
      if (owner !== undefined) {
        failures.push({
          server,
          message: `Tool ${tool.name} skipped: ${owner} already provides it`,
        });
        continue;
      }
      owners.set(tool.name, server);
      tools.push(toChatTool(client, server, tool, timeoutMs));
    }
  });

  return {
    tools,
    failures,
    close: async () => {
      const open = clients.splice(0);
      await Promise.all(open.map((c) => c.close().catch(() => {})));
    },
  };
}

async function connect(config: McpServerConfig, transports: McpTransports) {
  if (config.command)
    return listTools(transports.stdio({ ...config, command: config.command }));
  if (!config.url) throw new Error("Needs a command or a url");
  const url = new URL(config.url);
  try {
    return await listTools(transports.streamableHttp(url));
  } catch (error) {
    // A 4xx means the server has no Streamable HTTP endpoint: retry with SSE.
    if (
      error instanceof StreamableHTTPError &&
      error.code !== undefined &&
      error.code >= 400 &&
      error.code < 500
    )
      return listTools(transports.sse(url));
    throw error;
  }
}

async function listTools(transport: Transport) {
  const client = new Client(
    { name: "yappr-client", version: "1.0.0" },
    { capabilities: {} },
  );
  await client.connect(transport);
  try {
    return { client, listed: (await client.listTools()).tools };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

function connectErrorMessage(error: unknown): string {
  if (error instanceof Error && "code" in error && error.code === "ENOENT")
    return "Command not found";
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Non-200") ? "Auth/Connection Err" : message;
}

function toChatTool(
  client: Client,
  server: string,
  tool: McpTool,
  timeoutMs: number,
): ChatTool {
  return toolDefinition({
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: tool.inputSchema as SchemaInput,
  }).server(async (args: unknown) => {
    // stderr: stdout carries the streamed reply.
    console.error(`[mcp] ${server}: ${tool.name}`);
    const ac = new AbortController();
    const timer = setTimeout(
      () =>
        ac.abort(
          new Error(
            `MCP tool '${tool.name}' on server '${server}' timed out after ${timeoutMs}ms`,
          ),
        ),
      timeoutMs,
    );
    // def.server surfaces a thrown error as a tool error.
    try {
      const result = (await client.callTool(
        { name: tool.name, arguments: args as Record<string, unknown> },
        undefined,
        { signal: ac.signal, timeout: timeoutMs },
      )) as CallToolResult;
      return result.content;
    } catch (error) {
      throw ac.signal.aborted && ac.signal.reason instanceof Error
        ? ac.signal.reason
        : error;
    } finally {
      clearTimeout(timer);
    }
  });
}
