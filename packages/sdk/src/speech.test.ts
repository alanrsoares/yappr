import { afterAll, describe, expect, it } from "bun:test";
import { isErr, unwrapOk } from "@onrails/result";

import { createSpeechClient, filenameFor } from "./speech.js";

const seen: { synth?: unknown; filename?: string } = {};
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/health")
      return Response.json({
        tts: "ready",
        stt: "unavailable",
        tts_backend: "kokoro",
        stt_backend: null,
        tts_features: { cloning: false, speed: true, named_voices: true },
      });
    if (pathname === "/voices")
      return Response.json({
        voices: ["af_aoede", "am_adam"],
        default: "af_aoede",
      });
    if (pathname === "/synthesize") {
      seen.synth = await req.json();
      return new Response(new Uint8Array([1, 2, 3]));
    }
    if (pathname === "/transcribe") {
      const file = (await req.formData()).get("file");
      seen.filename = file instanceof File ? file.name : undefined;
      return Response.json({ text: "hello" });
    }
    return new Response("nope", { status: 500 });
  },
});
afterAll(() => server.stop(true));

const client = createSpeechClient(`${server.url}`);

describe("createSpeechClient", () => {
  it("reads health", async () => {
    expect(unwrapOk(await client.health())).toMatchObject({
      tts: "ready",
      stt: "unavailable",
      tts_backend: "kokoro",
      stt_backend: null,
    });
  });

  it("lists voices with the server default", async () => {
    expect(unwrapOk(await client.listVoices())).toEqual({
      voices: ["af_aoede", "am_adam"],
      default: "af_aoede",
    });
  });

  it("omits voice when none is given, so the server picks its default", async () => {
    const bytes = unwrapOk(await client.synthesize("hi"));
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3]);
    expect(seen.synth).toEqual({ text: "hi", speed: 1 });
  });

  it("sends a chosen voice", async () => {
    unwrapOk(await client.synthesize("hi", { voice: "am_adam", speed: 1.2 }));
    expect(seen.synth).toEqual({ text: "hi", voice: "am_adam", speed: 1.2 });
  });

  it("uploads with a format-hint filename", async () => {
    const blob = new Blob([new Uint8Array([0])], { type: "audio/wav" });
    expect(unwrapOk(await client.transcribe(blob))).toBe("hello");
    expect(seen.filename).toBe("recording.wav");
  });

  it("tags a non-2xx response as SpeechError", async () => {
    const r = await createSpeechClient(`${server.url}nope`).listVoices();
    expect(isErr(r) && r.error.kind).toBe("SpeechError");
  });

  it("names the server URL when nothing listens there", async () => {
    const closed = Bun.serve({ port: 0, fetch: () => new Response() });
    const url = `${closed.url}`;
    await closed.stop(true);
    const r = await createSpeechClient(url).health();
    expect(isErr(r) && r.error.message).toStartWith(
      `No Yappr server at ${url.replace(/\/$/, "")}.`,
    );
  });

  it.each([
    ["audio/wav", "recording.wav"],
    ["audio/webm;codecs=opus", "recording.webm"],
    ["audio/mpeg", "recording.mp3"],
    ["", "recording.bin"],
  ])("filenameFor(%s) → %s", (type, name) => {
    expect(filenameFor(new Blob([], { type }))).toBe(name);
  });
});
