import { timingSafeEqual } from "node:crypto";
import { isErr } from "@onrails/result";
import { loadServerSettings } from "@yappr/sdk/server-settings";
import { createSpeechClient, type SpeechError } from "@yappr/sdk/speech";
import type {
  StudioConnectedEvent,
  StudioHealthEvent,
  StudioJobEvent,
  StudioJobKind,
  StudioJobPhase,
  StudioVoicesEvent,
} from "./lib/event-types.js";
import { buildPage } from "./page.js";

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
  /** Longest a proxied request may take before Studio gives up on it (ms). */
  requestDeadlineMs?: number;
  /**
   * Per-launch secret the browser must present (via `studioLaunchUrl`) before
   * the proxy lends it `apiKey`. Required when `apiKey` is set.
   */
  sessionToken?: string;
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
  /^\/v1\/forced-alignment$/,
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

const sessionCookie = (port: number) => `yappr_studio_${port}`;

const sameSecret = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** URL that signs the browser into a Studio started with `sessionToken`. */
export const studioLaunchUrl = (server: { url: URL }, sessionToken?: string) =>
  sessionToken
    ? new URL(`/_auth?token=${encodeURIComponent(sessionToken)}`, server.url)
    : server.url;

function isAddrInUse(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = "code" in err ? String(err.code) : "";
  return code === "EADDRINUSE" || err.message.includes("EADDRINUSE");
}

interface JobMeta {
  kind: StudioJobKind;
  label: string;
}

/** The voice description in a `/synthesize` body, when it has one. */
function designIn(body: string): string | undefined {
  try {
    const { design } = JSON.parse(body) as { design?: unknown };
    return typeof design === "string" ? design.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** The work that a request gives the engine, or null when it is only a lookup. */
function classifyJob(
  method: string,
  upstreamPath: string,
  synthesizeBody?: string,
): JobMeta | null {
  if (method === "DELETE" && upstreamPath.startsWith("/v1/voices/")) {
    return { kind: "delete-voice", label: "Deleting voice" };
  }
  if (method !== "POST") return null;
  if (upstreamPath === "/transcribe") {
    return { kind: "transcribe", label: "Transcribing" };
  }
  if (upstreamPath === "/v1/forced-alignment") {
    return { kind: "transcribe", label: "Aligning words" };
  }
  if (upstreamPath === "/v1/voices/add") {
    return { kind: "save-voice", label: "Saving voice" };
  }
  const design = synthesizeBody && designIn(synthesizeBody);
  if (design) {
    const snippet = design.length > 48 ? `${design.slice(0, 48)}…` : design;
    return { kind: "design", label: `Designing voice: "${snippet}"` };
  }
  return upstreamPath === "/synthesize" ||
    upstreamPath.startsWith("/v1/text-to-speech/")
    ? { kind: "synthesize", label: "Speaking" }
    : null;
}

/** One request that the engine works on. Its first `done` or `failed` ends it; later calls do nothing. */
interface StudioJob {
  received: (bytes: number) => void;
  done: (status: number) => void;
  failed: (detail: string, status?: number) => void;
}

/** Pass a response body through, and tell `job` what arrives and how it ends. */
function followBody(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  job: StudioJob,
  status: number,
) {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          job.done(status);
          controller.close();
          return;
        }
        job.received(value.byteLength);
        controller.enqueue(value);
      } catch (err) {
        job.failed(err instanceof Error ? err.message : String(err), 502);
        controller.error(err);
      }
    },
    cancel() {
      job.failed("Stream cancelled by client.");
      void reader.cancel();
    },
  });
}

/** The server's own reason in an error body, else the start of the body. */
function errorDetail(text: string, status: number): string {
  try {
    const { detail } = JSON.parse(text) as { detail?: unknown };
    if (typeof detail === "string") return detail;
  } catch {
    // Not JSON.
  }
  return text.slice(0, 180) || `HTTP ${status}`;
}

const listError = ({ cause, message }: SpeechError) =>
  cause instanceof Error && cause.name === "ZodError"
    ? "Yappr server voice list is incompatible with Studio; update the server."
    : message;

function encodeSse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** Longest that one health or voices request may take (ms). */
const POLL_DEADLINE_MS = 8_000;

/** Watches the engine for every open page: its health, its voices and the jobs in flight. */
function createSseHub(
  upstreamBase: string,
  apiKey: string | undefined,
  pollIntervalMs: number,
) {
  const engine = createSpeechClient(upstreamBase, { apiKey });
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let polling: Promise<void> | null = null;
  let pollAbort = new AbortController();
  let jobCounter = 0;
  let consecutiveFailures = 0;
  let lastHealth: StudioHealthEvent | null = null;
  let lastVoices: StudioVoicesEvent | null = null;
  // Latest event per in-flight job, replayed to (re)connecting clients.
  const liveJobs = new Map<string, StudioJobEvent>();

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

  // Sent on every poll, changed or not: a page that got it wrong corrects itself.
  const tellHealth = (next: StudioHealthEvent) => {
    lastHealth = next;
    broadcast("health", next);
  };

  const tellVoices = (next: StudioVoicesEvent) => {
    if (JSON.stringify(next) === JSON.stringify(lastVoices)) return;
    lastVoices = next;
    broadcast("voices", next);
  };

  const lookAtEngine = async () => {
    // The engine renders on the server's event loop: during a job /health would
    // wait, time out and look like an outage.
    if (clients.size === 0 || liveJobs.size > 0) return;
    pollAbort = new AbortController();
    const { signal: stopped } = pollAbort;
    const options = () => ({
      signal: AbortSignal.any([stopped, AbortSignal.timeout(POLL_DEADLINE_MS)]),
    });

    const health = await engine.health(options());
    if (stopped.aborted) return;
    if (isErr(health)) {
      consecutiveFailures += 1;
      // One miss after an answer is not an outage.
      if (consecutiveFailures < 2 && lastHealth) return;
      return tellHealth({ online: false, health: null });
    }
    consecutiveFailures = 0;
    tellHealth({ online: true, health: health.value });

    const [list, accepted] = await Promise.all([
      engine.listStudioVoices({ all: true, metadata: true, ...options() }),
      engine.listVoices(options()),
    ]);
    if (stopped.aborted) return;
    tellVoices(
      isErr(list)
        ? { voices: [], error: listError(list.error) }
        : {
            voices: list.value.voices,
            defaultId: isErr(accepted) ? undefined : accepted.value.default,
          },
    );
  };

  /** Look at the engine now, or join the look in progress. */
  const poll = () => {
    polling ??= lookAtEngine().finally(() => {
      polling = null;
    });
    return polling;
  };

  /** Look at the engine again: a look in progress may have started too early to count. */
  const refresh = async () => {
    await polling;
    await poll();
  };

  const ensureLoops = () => {
    if (!pollTimer) {
      pollTimer = setInterval(() => void poll(), pollIntervalMs);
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
          } satisfies StudioConnectedEvent),
        );
        for (const job of liveJobs.values()) {
          controller.enqueue(encodeSse("job", job));
        }
        if (lastHealth) controller.enqueue(encodeSse("health", lastHealth));
        if (lastVoices) controller.enqueue(encodeSse("voices", lastVoices));
        void refresh();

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

  /** Follow a request until it ends. The engine is not polled meanwhile, and once right after. */
  const startJob = ({ kind, label }: JobMeta): StudioJob => {
    const id = `job-${Date.now()}-${++jobCounter}`;
    const startedAt = Date.now();
    let bytes = 0;

    const eventIn = (
      phase: StudioJobPhase,
      end?: Pick<StudioJobEvent, "status" | "detail">,
    ): StudioJobEvent => {
      const ts = Date.now();
      const elapsedMs = ts - startedAt;
      return { id, kind, label, phase, elapsedMs, bytes, ts, ...end };
    };
    const progress = (phase: StudioJobPhase) => {
      const event = eventIn(phase);
      liveJobs.set(id, event);
      broadcast("job", event);
    };
    const end = (
      phase: "done" | "error",
      how: Pick<StudioJobEvent, "status" | "detail">,
    ) => {
      if (!liveJobs.delete(id)) return;
      clearInterval(ticker);
      broadcast("job", eventIn(phase, how));
      void refresh();
    };

    consecutiveFailures = 0;
    pollAbort.abort();
    progress("started");
    const ticker = setInterval(
      () => progress(bytes > 0 ? "streaming" : "running"),
      500,
    );
    return {
      received: (count) => {
        bytes += count;
      },
      done: (status) => end("done", { status }),
      failed: (detail, status) => end("error", { detail, status }),
    };
  };

  return { subscribe, refresh, startJob };
}

type ServerConfig = {
  hostname: string;
  upstreamBase: string;
  apiKey?: string;
  pollIntervalMs: number;
  requestDeadlineMs: number;
  sessionToken?: string;
};

function createServer(
  port: number,
  {
    hostname,
    upstreamBase,
    apiKey,
    pollIntervalMs,
    requestDeadlineMs,
    sessionToken,
  }: ServerConfig,
) {
  const hub = createSseHub(upstreamBase, apiKey, pollIntervalMs);
  const page = buildPage();

  return Bun.serve({
    hostname,
    port,
    idleTimeout: 120,
    async fetch(req, server) {
      const url = new URL(req.url);
      const boundPort = server.port ?? port;
      if (url.pathname === "/_auth" && sessionToken) {
        const given = url.searchParams.get("token") ?? "";
        if (!sameSecret(given, sessionToken)) {
          return new Response("Forbidden", { status: 403 });
        }
        const cookie = new Bun.Cookie(sessionCookie(boundPort), sessionToken, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
        });
        return new Response(null, {
          status: 302,
          headers: { Location: "/", "Set-Cookie": cookie.serialize() },
        });
      }
      if (
        url.pathname.startsWith("/api/") &&
        !isTrustedRequest(req, hostname, boundPort)
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      // Lending apiKey to any local process would bypass the key; demand the launch secret.
      if (url.pathname.startsWith("/api/") && sessionToken) {
        const cookies = new Bun.CookieMap(req.headers.get("cookie") ?? "");
        const given = cookies.get(sessionCookie(boundPort)) ?? "";
        if (!sameSecret(given, sessionToken)) {
          return new Response("Unauthorized: open the Studio launch URL.", {
            status: 401,
          });
        }
      }
      if (url.pathname === "/api/_refresh") {
        await hub.refresh();
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/api/_events") {
        return hub.subscribe(req);
      }
      if (!url.pathname.startsWith("/api/")) {
        const file = (await page).get(url.pathname);
        return file
          ? new Response(file)
          : new Response("Not Found", { status: 404 });
      }
      // A render sends nothing until it ends, which can take minutes.
      server.timeout(req, 0);

      const upstreamPath = url.pathname.slice("/api".length);
      if (!isAllowedUpstream(upstreamPath)) {
        return new Response("Not Found", { status: 404 });
      }
      const target = `${upstreamBase}${upstreamPath}${url.search}`;
      const isSynthesize =
        req.method === "POST" && upstreamPath === "/synthesize";
      // Read here, not streamed: a design's description is in the job's label.
      const synthesizeBody = isSynthesize ? await req.text() : undefined;
      const jobMeta = classifyJob(req.method, upstreamPath, synthesizeBody);
      const job = jobMeta && hub.startJob(jobMeta);

      try {
        const res = await fetch(target, {
          method: req.method,
          headers: copyProxyHeaders(req.headers, apiKey),
          body: synthesizeBody ?? req.body ?? undefined,
          // Bun's fetch gives up after five silent minutes; long renders need more.
          timeout: false,
          // A lost server would otherwise hold the job, and health polls, forever.
          // Not tied to req.signal: a reload must not end a render that goes on upstream.
          signal: AbortSignal.timeout(requestDeadlineMs),
        });
        const answer = (body: ConstructorParameters<typeof Response>[0]) =>
          new Response(body, {
            status: res.status,
            statusText: res.statusText,
            headers: copyProxyHeaders(res.headers),
          });

        if (!job) return answer(res.body);
        if (!res.ok) {
          const text = await res.text();
          job.failed(errorDetail(text, res.status), res.status);
          return answer(text);
        }
        if (res.body) return answer(followBody(res.body, job, res.status));
        job.done(res.status);
        return answer(null);
      } catch (err) {
        const why = err instanceof Error ? `: ${err.message}` : ".";
        const detail = `Yappr server unreachable at ${upstreamBase}${why}`;
        job?.failed(detail, 502);
        return Response.json({ detail }, { status: 502 });
      }
    },
  });
}

/** Start the local Bun Studio server with `/api/*` proxying and `/api/_events` SSE telemetry. */
export function startStudioServer(options: StudioServerOptions) {
  const upstreamBase = options.serverUrl.replace(/\/+$/, "");
  const hostname = options.hostname ?? "127.0.0.1";
  if (options.apiKey && !options.sessionToken) {
    throw new Error("startStudioServer: sessionToken is required with apiKey.");
  }
  const config: ServerConfig = {
    hostname,
    upstreamBase,
    apiKey: options.apiKey,
    pollIntervalMs: options.pollIntervalMs ?? 5_000,
    requestDeadlineMs: options.requestDeadlineMs ?? 60 * 60_000,
    sessionToken: options.sessionToken,
  };
  if (options.port !== undefined) return createServer(options.port, config);
  try {
    return createServer(DEFAULT_STUDIO_PORT, config);
  } catch (err) {
    if (!isAddrInUse(err)) throw err;
    return createServer(0, config);
  }
}

if (import.meta.main) {
  const settings = await loadServerSettings();
  if (isErr(settings)) throw new Error(settings.error.message);
  const { url: serverUrl, apiKey } = settings.value;
  const sessionToken = apiKey ? crypto.randomUUID() : undefined;
  const server = startStudioServer({ serverUrl, apiKey, sessionToken });
  console.log(`Yappr Studio  ${studioLaunchUrl(server, sessionToken)}`);
  console.log(`Yappr Server  ${serverUrl}`);
}
