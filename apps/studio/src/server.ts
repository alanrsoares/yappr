import { isErr } from "@onrails/result";
import { loadConfig, resolveApiKey, resolveServerUrl } from "@yappr/sdk/config";
import indexHtml from "./index.html";

export const DEFAULT_STUDIO_PORT = 4321;

export interface StudioServerOptions {
  /** Target Yappr inference server URL (e.g. http://localhost:8000). */
  serverUrl: string;
  /** Optional API key forwarded as `xi-api-key`. */
  apiKey?: string;
  /** Explicit port to bind. When omitted, binds DEFAULT_STUDIO_PORT with ephemeral fallback if busy. */
  port?: number;
  /** Hostname to bind (defaults to 127.0.0.1). */
  hostname?: string;
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

function copyProxyHeaders(source: Headers, apiKey?: string): Headers {
  const out = new Headers();
  for (const [key, value] of source.entries()) {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      out.set(key, value);
    }
  }
  if (apiKey) out.set("xi-api-key", apiKey);
  return out;
}

function isAddrInUse(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "code" in err ? String(err.code) : "";
  return code === "EADDRINUSE" || err.message.includes("EADDRINUSE");
}

function createServer(
  port: number,
  hostname: string,
  upstreamBase: string,
  apiKey?: string,
) {
  return Bun.serve({
    hostname,
    port,
    routes: {
      "/": indexHtml,
    },
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/_studio") {
        return Response.json({ serverUrl: upstreamBase });
      }
      if (!url.pathname.startsWith("/api/")) {
        return new Response("Not Found", { status: 404 });
      }
      const upstreamPath = url.pathname.slice("/api".length);
      const target = `${upstreamBase}${upstreamPath}${url.search}`;
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      try {
        const res = await fetch(target, {
          method: req.method,
          headers: copyProxyHeaders(req.headers, apiKey),
          body: hasBody ? req.body : undefined,
        });
        const responseHeaders = copyProxyHeaders(res.headers);
        return new Response(res.body, {
          status: res.status,
          statusText: res.statusText,
          headers: responseHeaders,
        });
      } catch (err) {
        const detail =
          err instanceof Error
            ? `Yappr server unreachable at ${upstreamBase}: ${err.message}`
            : `Yappr server unreachable at ${upstreamBase}.`;
        return Response.json({ detail }, { status: 502 });
      }
    },
    development: process.env.NODE_ENV !== "production",
  });
}

/** Start the local Bun Studio server with `/api/*` proxying to `serverUrl`. */
export function startStudioServer(options: StudioServerOptions) {
  const upstreamBase = options.serverUrl.replace(/\/+$/, "");
  const hostname = options.hostname ?? "127.0.0.1";
  if (options.port !== undefined) {
    return createServer(options.port, hostname, upstreamBase, options.apiKey);
  }
  try {
    return createServer(
      DEFAULT_STUDIO_PORT,
      hostname,
      upstreamBase,
      options.apiKey,
    );
  } catch (err) {
    if (!isAddrInUse(err)) throw err;
    return createServer(0, hostname, upstreamBase, options.apiKey);
  }
}

if (import.meta.main) {
  const loaded = await loadConfig();
  const cfg = isErr(loaded) ? { cli: {} } : loaded.value;
  const resolved = resolveServerUrl(Bun.env.YAPPR_SERVER_URL, cfg.cli);
  const serverUrl = isErr(resolved) ? "http://localhost:8000" : resolved.value;
  const apiKey = resolveApiKey(Bun.env.YAPPR_API_KEY, cfg);
  const server = startStudioServer({ serverUrl, apiKey });
  console.log(`Yappr Studio  ${server.url}`);
  console.log(`Yappr Server  ${serverUrl}`);
}
