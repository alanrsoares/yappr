import { afterEach, describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { startStudioServer, studioLaunchUrl } from "./server.js";

const servers: Array<ReturnType<typeof Bun.serve>> = [];

afterEach(() => {
  while (servers.length > 0) {
    servers.pop()?.stop(true);
  }
});

describe("startStudioServer", () => {
  it("serves the Studio HTML, exposes /api/_studio, and proxies /api/* with apiKey", async () => {
    const seen: { key: string | null; path: string } = {
      key: null,
      path: "",
    };

    const upstream = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        seen.path = `${url.pathname}${url.search}`;
        seen.key = req.headers.get("xi-api-key");
        if (url.pathname === "/health") {
          return Response.json({
            tts: "ready",
            stt: "ready",
            tts_backend: "qwen3-tts",
            stt_backend: "whisper",
            tts_features: {
              cloning: true,
              speed: false,
              named_voices: false,
              design: true,
            },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    servers.push(upstream);

    const studio = startStudioServer({
      port: 0,
      serverUrl: upstream.url.toString(),
      apiKey: "secret-test-key",
      sessionToken: "launch-secret",
    });
    servers.push(studio);

    // Without the launch secret the proxy must not lend the key.
    expect((await fetch(`${studio.url}api/health`)).status).toBe(401);
    expect(seen.path).toBe("");
    const badAuth = await fetch(`${studio.url}_auth?token=wrong`, {
      redirect: "manual",
    });
    expect(badAuth.status).toBe(403);
    const auth = await fetch(studioLaunchUrl(studio, "launch-secret"), {
      redirect: "manual",
    });
    expect(auth.status).toBe(302);
    const setCookie = auth.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    const cookie = { Cookie: setCookie.split(";")[0] ?? "" };

    const htmlRes = await fetch(studio.url);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("<title>Yappr Studio</title>");

    const metaRes = await fetch(`${studio.url}api/_studio`, {
      headers: cookie,
    });
    expect(metaRes.status).toBe(200);
    expect(await metaRes.json()).toEqual({
      serverUrl: upstream.url.toString().replace(/\/+$/, ""),
    });

    const healthRes = await fetch(`${studio.url}api/health?probe=1`, {
      headers: cookie,
    });
    expect(healthRes.status).toBe(200);
    expect(seen.path).toBe("/health?probe=1");
    expect(seen.key).toBe("secret-test-key");
    expect((await healthRes.json()).tts_backend).toBe("qwen3-tts");
  });

  it("serves a styled page when started from any folder", async () => {
    // Bun reads bunfig.toml from the start folder, so this needs its own process.
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { buildPage } from ${JSON.stringify(`${import.meta.dir}/page.ts`)};
         for (const [path, file] of await buildPage())
           if (path.endsWith(".css")) console.log(await file.text());`,
      ],
      { cwd: tmpdir(), stdout: "pipe" },
    );
    const css = await new Response(child.stdout).text();
    expect(css).toContain(".bg-voice");
    expect(css).not.toMatch(/@(theme|tailwind|apply)\b/);
  });

  it("answers 404 for a path that is not part of the page", async () => {
    const studio = startStudioServer({
      port: 0,
      serverUrl: "http://127.0.0.1:1",
    });
    servers.push(studio);
    expect((await fetch(`${studio.url}package.json`)).status).toBe(404);
  });

  it("streams live SSE health and proxy job lifecycle events on /api/_events", async () => {
    const upstream = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/health") {
          return Response.json({
            tts: "ready",
            stt: "ready",
            tts_backend: "breeze",
            stt_backend: "whisper",
            tts_features: {
              cloning: true,
              speed: false,
              named_voices: true,
              design: true,
            },
          });
        }
        if (url.pathname === "/v1/voices") {
          return Response.json({ voices: [] });
        }
        if (url.pathname === "/synthesize" && req.method === "POST") {
          return new Response(new Uint8Array(64), {
            headers: { "Content-Type": "audio/wav" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    servers.push(upstream);

    const studio = startStudioServer({
      port: 0,
      serverUrl: upstream.url.toString(),
      pollIntervalMs: 60_000,
    });
    servers.push(studio);

    const abort = new AbortController();
    const sseRes = await fetch(`${studio.url}api/_events`, {
      signal: abort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = sseRes.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let buffer = "";

    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3_000;
      while (!buffer.includes(needle) && Date.now() < deadline) {
        const next = await reader?.read();
        if (!next || next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
      }
      return buffer;
    };

    await readUntil("event: health");
    expect(buffer).toContain("event: connected");
    expect(buffer).toContain('"tts_backend":"breeze"');

    const synthRes = await fetch(`${studio.url}api/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello", design: "warm" }),
    });
    expect(synthRes.status).toBe(200);
    expect((await synthRes.arrayBuffer()).byteLength).toBe(64);

    await readUntil('"phase":"done"');
    expect(buffer).toContain("event: job");
    expect(buffer).toContain('"phase":"started"');
    expect(buffer).toContain('"phase":"done"');
    expect(buffer).toContain('"bytes":64');

    abort.abort();
  });

  it("replays in-flight jobs to clients that connect mid-job", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const upstream = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/synthesize") {
          await gate;
          return new Response(new Uint8Array(8));
        }
        return Response.json({ voices: [] });
      },
    });
    servers.push(upstream);
    const studio = startStudioServer({
      port: 0,
      serverUrl: upstream.url.toString(),
      pollIntervalMs: 60_000,
    });
    servers.push(studio);

    const synth = fetch(`${studio.url}api/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    await Bun.sleep(50);

    const abort = new AbortController();
    const sse = await fetch(`${studio.url}api/_events`, {
      signal: abort.signal,
    });
    const reader = sse.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!buffer.includes("event: job")) {
      const next = await reader?.read();
      if (!next || next.done) break;
      buffer += decoder.decode(next.value, { stream: true });
    }
    expect(buffer).toMatch(/"activeJobIds":\["job-[^"]+"\]/);
    expect(buffer).toContain("event: job");

    release();
    await (await synth).arrayBuffer();
    abort.abort();
  });

  it("ends a job whose upstream never answers, and polls health again", async () => {
    let healthHits = 0;
    const upstream = Bun.serve({
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/synthesize")
          return new Promise<Response>(() => {});
        healthHits++;
        return Response.json({ voices: [] });
      },
    });
    servers.push(upstream);
    const studio = startStudioServer({
      port: 0,
      serverUrl: upstream.url.toString(),
      pollIntervalMs: 60_000,
      requestDeadlineMs: 100,
    });
    servers.push(studio);

    const res = await fetch(`${studio.url}api/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
      signal: AbortSignal.timeout(2_000),
    });
    expect(res.status).toBe(502);

    // A new client polls at once, but only while no job is active.
    const abort = new AbortController();
    await fetch(`${studio.url}api/_events`, { signal: abort.signal });
    await Bun.sleep(50);
    abort.abort();
    expect(healthHits).toBeGreaterThan(0);
  });

  it("refuses cross-origin callers and non-Studio upstream routes", async () => {
    let upstreamHits = 0;
    const upstream = Bun.serve({
      port: 0,
      fetch() {
        upstreamHits++;
        return Response.json({ ok: true });
      },
    });
    servers.push(upstream);

    const studio = startStudioServer({
      port: 0,
      serverUrl: upstream.url.toString(),
      pollIntervalMs: 60_000,
    });
    servers.push(studio);

    const shutdown = await fetch(`${studio.url}api/shutdown`, {
      method: "POST",
    });
    expect(shutdown.status).toBe(404);

    const crossSite = await fetch(`${studio.url}api/health`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(crossSite.status).toBe(403);

    const rebound = await fetch(`${studio.url}api/health`, {
      headers: { Host: `evil.example:${studio.port}` },
    });
    expect(rebound.status).toBe(403);

    expect(upstreamHits).toBe(0);
  });
});
