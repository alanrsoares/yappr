import { isErr } from "@onrails/result";
import { loadConfig, resolveApiKey, resolveServerUrl } from "@yappr/sdk/config";
import indexHtml from "./index.html";
import type {
  StudioHealthEvent,
  StudioJobEvent,
  StudioJobKind,
  StudioVoicesEvent,
} from "./lib/event-types.js";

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
  /** Health/voices poll interval while SSE clients are connected (ms). */
  pollIntervalMs?: number;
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
  "x-studio-job",
]);

const encoder = new TextEncoder();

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

// Upstream routes the Studio UI calls; anything else (e.g. /shutdown) is refused.
const ALLOWED_UPSTREAM = [
  /^\/health$/,
  /^\/synthesize$/,
  /^\/transcribe$/,
  /^\/voices$/,
  /^\/v1\/voices(\/[^/]+)*$/,
  /^\/v1\/text-to-speech\/[^/]+$/,
];

export const isAllowedUpstream = (path: string) =>
  ALLOWED_UPSTREAM.some((re) => re.test(path));

/**
 * Only the Studio page may use the proxy: the Host header must name this
 * loopback server (blocks DNS rebinding) and browser requests must be
 * same-origin (blocks cross-site requests from other pages).
 */
export function isTrustedRequest(
  req: Request,
  hostname: string,
  port: number,
): boolean {
  const host = req.headers.get("host");
  const hosts = new Set(
    [hostname, "localhost", "127.0.0.1", "[::1]"].map((h) => `${h}:${port}`),
  );
  if (!host || !hosts.has(host)) return false;
  const origin = req.headers.get("origin");
  if (origin && origin !== `http://${host}`) return false;
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

function isAddrInUse(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "code" in err ? String(err.code) : "";
  return code === "EADDRINUSE" || err.message.includes("EADDRINUSE");
}

function classifyJob(
  method: string,
  upstreamPath: string,
  hint: string | null,
): { kind: StudioJobKind; label: string } | null {
  if (method === "POST" && upstreamPath === "/synthesize") {
    if (hint === "design") {
      return { kind: "design", label: "Synthesizing voice design take" };
    }
    return { kind: "synthesize", label: "Synthesizing speech" };
  }
  if (method === "POST" && upstreamPath.startsWith("/v1/text-to-speech/")) {
    return { kind: "synthesize", label: "Auditioning voice sample" };
  }
  if (method === "POST" && upstreamPath === "/transcribe") {
    return { kind: "transcribe", label: "Transcribing reference clip" };
  }
  if (method === "POST" && upstreamPath === "/v1/voices/add") {
    return { kind: "save-voice", label: "Saving voice to bank" };
  }
  if (method === "DELETE" && upstreamPath.startsWith("/v1/voices/")) {
    return { kind: "delete-voice", label: "Removing voice from bank" };
  }
  return null;
}

function encodeSse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function createSseHub(
  upstreamBase: string,
  apiKey: string | undefined,
  pollIntervalMs: number,
) {
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let polling = false;
  let pollAbort: AbortController | null = null;
  let activeJobs = 0;
  let consecutiveFailures = 0;
  let lastHealthJson: string | null = null;
  let lastVoicesJson: string | null = null;
  let lastHealthPayload: StudioHealthEvent | null = null;
  let lastVoicesPayload: StudioVoicesEvent | null = null;
  // Latest event per in-flight job, replayed to (re)connecting clients.
  const liveJobs = new Map<string, StudioJobEvent>();

  const authHeaders = (): Record<string, string> =>
    apiKey ? { "xi-api-key": apiKey } : {};

  const broadcast = (event: string, data: unknown) => {
    if (clients.size === 0) return;
    const frame = encodeSse(event, data);
    for (const ctrl of clients) {
      try {
        ctrl.enqueue(frame);
      } catch {
        clients.delete(ctrl);
      }
    }
  };

  const pollNow = async (forceBroadcast = false) => {
    // FastAPI runs GPU synthesis synchronously on its event loop thread, so
    // probing /health while a job is in flight would queue and falsely time out.
    if (polling || activeJobs > 0) return;
    polling = true;
    const ac = new AbortController();
    pollAbort = ac;
    try {
      const healthRes = await fetch(`${upstreamBase}/health`, {
        headers: authHeaders(),
        signal: AbortSignal.any([ac.signal, AbortSignal.timeout(8_000)]),
      });
      if (ac.signal.aborted || activeJobs > 0) return;
      if (!healthRes.ok) {
        consecutiveFailures += 1;
        if (consecutiveFailures < 2 && lastHealthJson) {
          return;
        }
        const next: StudioHealthEvent = {
          online: false,
          health: null,
          ts: Date.now(),
        };
        const digest = "offline";
        lastHealthPayload = next;
        if (forceBroadcast || lastHealthJson !== digest) {
          lastHealthJson = digest;
          broadcast("health", next);
        }
        return;
      }
      consecutiveFailures = 0;
      const healthData = await healthRes.json();
      const healthDigest = JSON.stringify(healthData);
      const healthPayload: StudioHealthEvent = {
        online: true,
        health: healthData,
        ts: Date.now(),
      };
      lastHealthPayload = healthPayload;
      if (forceBroadcast || lastHealthJson !== healthDigest) {
        lastHealthJson = healthDigest;
        broadcast("health", healthPayload);
      }

      const voicesRes = await fetch(`${upstreamBase}/v1/voices?all=true`, {
        headers: authHeaders(),
        signal: AbortSignal.any([ac.signal, AbortSignal.timeout(8_000)]),
      });
      if (ac.signal.aborted || activeJobs > 0) return;
      if (voicesRes.ok) {
        const voicesJson = (await voicesRes.json()) as { voices?: unknown[] };
        const list = Array.isArray(voicesJson.voices) ? voicesJson.voices : [];
        const voicesDigest = JSON.stringify(list);
        const voicesPayload: StudioVoicesEvent = {
          voices: list,
          ts: Date.now(),
        };
        lastVoicesPayload = voicesPayload;
        if (forceBroadcast || lastVoicesJson !== voicesDigest) {
          lastVoicesJson = voicesDigest;
          broadcast("voices", voicesPayload);
        }
      }
    } catch {
      if (ac.signal.aborted || activeJobs > 0) return;
      consecutiveFailures += 1;
      if (consecutiveFailures < 2 && lastHealthJson) {
        return;
      }
      const next: StudioHealthEvent = {
        online: false,
        health: null,
        ts: Date.now(),
      };
      lastHealthPayload = next;
      if (forceBroadcast || lastHealthJson !== "offline") {
        lastHealthJson = "offline";
        broadcast("health", next);
      }
    } finally {
      if (pollAbort === ac) pollAbort = null;
      polling = false;
    }
  };

  const ensureLoops = () => {
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        void pollNow(false);
      }, pollIntervalMs);
    }
    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        const ping = encoder.encode(": keepalive\n\n");
        for (const ctrl of clients) {
          try {
            ctrl.enqueue(ping);
          } catch {
            clients.delete(ctrl);
          }
        }
      }, 15_000);
    }
  };

  const maybeStopLoops = () => {
    if (clients.size > 0) return;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const subscribe = (req: Request): Response => {
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
        clients.add(controller);
        ensureLoops();

        controller.enqueue(
          encodeSse("connected", {
            serverUrl: upstreamBase,
            activeJobIds: [...liveJobs.keys()],
            ts: Date.now(),
          }),
        );
        for (const job of liveJobs.values()) {
          controller.enqueue(encodeSse("job", job));
        }
        if (lastHealthPayload) {
          controller.enqueue(encodeSse("health", lastHealthPayload));
        }
        if (lastVoicesPayload) {
          controller.enqueue(encodeSse("voices", lastVoicesPayload));
        }
        void pollNow(true);

        req.signal.addEventListener("abort", () => {
          if (controllerRef) {
            clients.delete(controllerRef);
            maybeStopLoops();
          }
        });
      },
      cancel() {
        if (controllerRef) {
          clients.delete(controllerRef);
          maybeStopLoops();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  };

  const emitJob = (event: StudioJobEvent) => {
    if (event.phase === "done" || event.phase === "error") {
      liveJobs.delete(event.id);
    } else {
      liveJobs.set(event.id, event);
    }
    broadcast("job", event);
  };

  const beginJob = () => {
    activeJobs += 1;
    consecutiveFailures = 0;
    if (pollAbort) {
      pollAbort.abort();
      pollAbort = null;
    }
  };

  const endJob = () => {
    activeJobs = Math.max(0, activeJobs - 1);
  };

  return { subscribe, emitJob, beginJob, endJob, pollNow };
}

function createServer(
  port: number,
  hostname: string,
  upstreamBase: string,
  apiKey?: string,
  pollIntervalMs = 5_000,
) {
  const hub = createSseHub(upstreamBase, apiKey, pollIntervalMs);
  let jobCounter = 0;

  return Bun.serve({
    hostname,
    port,
    idleTimeout: 120,
    routes: {
      "/": indexHtml,
    },
    async fetch(req, server) {
      const url = new URL(req.url);
      if (
        url.pathname.startsWith("/api/") &&
        !isTrustedRequest(req, hostname, server.port ?? port)
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      if (url.pathname === "/api/_studio") {
        return Response.json({ serverUrl: upstreamBase });
      }
      if (url.pathname === "/api/_events") {
        return hub.subscribe(req);
      }
      if (!url.pathname.startsWith("/api/")) {
        return new Response("Not Found", { status: 404 });
      }

      const upstreamPath = url.pathname.slice("/api".length);
      if (!isAllowedUpstream(upstreamPath)) {
        return new Response("Not Found", { status: 404 });
      }
      const target = `${upstreamBase}${upstreamPath}${url.search}`;
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      let forwardBody: Request["body"] | string | undefined = hasBody
        ? req.body
        : undefined;
      let jobMeta = classifyJob(
        req.method,
        upstreamPath,
        req.headers.get("x-studio-job"),
      );

      // Peek at JSON /synthesize payload so Voice Design jobs get a live descriptive label.
      if (
        req.method === "POST" &&
        upstreamPath === "/synthesize" &&
        req.headers.get("content-type")?.includes("application/json")
      ) {
        const rawText = await req.text();
        forwardBody = rawText;
        try {
          const parsed = JSON.parse(rawText) as { design?: unknown };
          if (typeof parsed.design === "string" && parsed.design.trim()) {
            const snippet = parsed.design.trim().slice(0, 48);
            jobMeta = {
              kind: "design",
              label: `Designing voice: "${snippet}${parsed.design.trim().length > 48 ? "…" : ""}"`,
            };
          }
        } catch {
          // keep default classifyJob label
        }
      }

      const jobId = jobMeta ? `job-${Date.now()}-${++jobCounter}` : null;
      const startedAt = Date.now();
      let jobTickTimer: ReturnType<typeof setInterval> | null = null;
      let jobReleased = false;

      const releaseJob = () => {
        if (jobTickTimer) {
          clearInterval(jobTickTimer);
          jobTickTimer = null;
        }
        if (jobMeta && !jobReleased) {
          jobReleased = true;
          hub.endJob();
        }
      };

      if (jobMeta && jobId) {
        hub.beginJob();
        hub.emitJob({
          id: jobId,
          kind: jobMeta.kind,
          label: jobMeta.label,
          phase: "started",
          elapsedMs: 0,
          ts: startedAt,
        });
        jobTickTimer = setInterval(() => {
          const now = Date.now();
          hub.emitJob({
            id: jobId,
            kind: jobMeta.kind,
            label: jobMeta.label,
            phase: "running",
            elapsedMs: now - startedAt,
            ts: now,
          });
        }, 500);
      }

      try {
        const res = await fetch(target, {
          method: req.method,
          headers: copyProxyHeaders(req.headers, apiKey),
          body: forwardBody,
        });
        const responseHeaders = copyProxyHeaders(res.headers);

        if (!jobMeta || !jobId) {
          return new Response(res.body, {
            status: res.status,
            statusText: res.statusText,
            headers: responseHeaders,
          });
        }

        if (jobTickTimer) {
          clearInterval(jobTickTimer);
          jobTickTimer = null;
        }

        if (!res.ok) {
          const text = await res.text();
          let detail = text.slice(0, 180) || `HTTP ${res.status}`;
          try {
            const parsed = JSON.parse(text) as { detail?: unknown };
            if (typeof parsed.detail === "string") detail = parsed.detail;
          } catch {
            // keep raw detail snippet
          }
          hub.emitJob({
            id: jobId,
            kind: jobMeta.kind,
            label: jobMeta.label,
            phase: "error",
            elapsedMs: Date.now() - startedAt,
            status: res.status,
            detail,
            ts: Date.now(),
          });
          releaseJob();
          return new Response(text, {
            status: res.status,
            statusText: res.statusText,
            headers: responseHeaders,
          });
        }

        if (!res.body) {
          hub.emitJob({
            id: jobId,
            kind: jobMeta.kind,
            label: jobMeta.label,
            phase: "done",
            elapsedMs: Date.now() - startedAt,
            bytes: 0,
            status: res.status,
            ts: Date.now(),
          });
          releaseJob();
          if (
            jobMeta.kind === "save-voice" ||
            jobMeta.kind === "delete-voice"
          ) {
            void hub.pollNow(true);
          }
          return new Response(null, {
            status: res.status,
            statusText: res.statusText,
            headers: responseHeaders,
          });
        }

        let totalBytes = 0;
        let lastEmitAt = 0;
        const upstreamReader = res.body.getReader();
        const monitored = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await upstreamReader.read();
              if (done) {
                hub.emitJob({
                  id: jobId,
                  kind: jobMeta.kind,
                  label: jobMeta.label,
                  phase: "done",
                  elapsedMs: Date.now() - startedAt,
                  bytes: totalBytes,
                  status: res.status,
                  ts: Date.now(),
                });
                releaseJob();
                if (
                  jobMeta.kind === "save-voice" ||
                  jobMeta.kind === "delete-voice"
                ) {
                  void hub.pollNow(true);
                }
                controller.close();
                return;
              }
              totalBytes += value.byteLength;
              const now = Date.now();
              if (now - lastEmitAt >= 120) {
                lastEmitAt = now;
                hub.emitJob({
                  id: jobId,
                  kind: jobMeta.kind,
                  label: jobMeta.label,
                  phase: "streaming",
                  elapsedMs: now - startedAt,
                  bytes: totalBytes,
                  ts: now,
                });
              }
              controller.enqueue(value);
            } catch (err) {
              hub.emitJob({
                id: jobId,
                kind: jobMeta.kind,
                label: jobMeta.label,
                phase: "error",
                elapsedMs: Date.now() - startedAt,
                status: 502,
                detail: err instanceof Error ? err.message : String(err),
                ts: Date.now(),
              });
              releaseJob();
              controller.error(err);
            }
          },
          cancel() {
            if (!jobReleased) {
              hub.emitJob({
                id: jobId,
                kind: jobMeta.kind,
                label: jobMeta.label,
                phase: "error",
                elapsedMs: Date.now() - startedAt,
                bytes: totalBytes,
                detail: "Stream cancelled by client.",
                ts: Date.now(),
              });
            }
            releaseJob();
            void upstreamReader.cancel();
          },
        });

        return new Response(monitored, {
          status: res.status,
          statusText: res.statusText,
          headers: responseHeaders,
        });
      } catch (err) {
        const detail =
          err instanceof Error
            ? `Yappr server unreachable at ${upstreamBase}: ${err.message}`
            : `Yappr server unreachable at ${upstreamBase}.`;
        if (jobMeta && jobId) {
          hub.emitJob({
            id: jobId,
            kind: jobMeta.kind,
            label: jobMeta.label,
            phase: "error",
            elapsedMs: Date.now() - startedAt,
            status: 502,
            detail,
            ts: Date.now(),
          });
        }
        releaseJob();
        return Response.json({ detail }, { status: 502 });
      }
    },
    development: process.env.NODE_ENV !== "production",
  });
}

/** Start the local Bun Studio server with `/api/*` proxying and `/api/_events` SSE telemetry. */
export function startStudioServer(options: StudioServerOptions) {
  const upstreamBase = options.serverUrl.replace(/\/+$/, "");
  const hostname = options.hostname ?? "127.0.0.1";
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  if (options.port !== undefined) {
    return createServer(
      options.port,
      hostname,
      upstreamBase,
      options.apiKey,
      pollIntervalMs,
    );
  }
  try {
    return createServer(
      DEFAULT_STUDIO_PORT,
      hostname,
      upstreamBase,
      options.apiKey,
      pollIntervalMs,
    );
  } catch (err) {
    if (!isAddrInUse(err)) throw err;
    return createServer(
      0,
      hostname,
      upstreamBase,
      options.apiKey,
      pollIntervalMs,
    );
  }
}

if (import.meta.main) {
  const loaded = await loadConfig();
  if (isErr(loaded)) throw new Error(loaded.error.message);
  const cfg = loaded.value;
  const resolved = resolveServerUrl(Bun.env.YAPPR_SERVER_URL, cfg.cli);
  if (isErr(resolved)) throw new Error(resolved.error.message);
  const serverUrl = resolved.value;
  const apiKey = resolveApiKey(Bun.env.YAPPR_API_KEY, cfg);
  const server = startStudioServer({ serverUrl, apiKey });
  console.log(`Yappr Studio  ${server.url}`);
  console.log(`Yappr Server  ${serverUrl}`);
}
