import { afterEach, describe, expect, it } from "bun:test";
import { startStudioServer } from "./server.js";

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
    });
    servers.push(studio);

    const htmlRes = await fetch(studio.url);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("YAPPR STUDIO");

    const metaRes = await fetch(`${studio.url}api/_studio`);
    expect(metaRes.status).toBe(200);
    expect(await metaRes.json()).toEqual({
      serverUrl: upstream.url.toString().replace(/\/+$/, ""),
    });

    const healthRes = await fetch(`${studio.url}api/health?probe=1`);
    expect(healthRes.status).toBe(200);
    expect(seen.path).toBe("/health?probe=1");
    expect(seen.key).toBe("secret-test-key");
    expect((await healthRes.json()).tts_backend).toBe("qwen3-tts");
  });
});
