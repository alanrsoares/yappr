import { afterAll, describe, expect, it } from "bun:test";
import { isErr, unwrapOk } from "@onrails/result";

import {
  createSpeechClient,
  filenameFor,
  ServerUnreachableError,
} from "./speech.js";

const seen: {
  url?: string;
  text?: unknown;
  synth?: unknown;
  filename?: string;
  speakers?: unknown;
  key?: string | null;
} = {};
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    seen.key = req.headers.get("xi-api-key");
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
    if (pathname === "/v1/forced-alignment") {
      seen.text = (await req.formData()).get("text");
      const words = [{ text: "hi", start: 0.1, end: 0.4, loss: 0 }];
      return Response.json({ characters: [], words, loss: 0 });
    }
    if (pathname.startsWith("/v1/text-to-speech/")) {
      seen.url = req.url.slice(server.url.href.length - 1);
      seen.synth = await req.json();
      return new Response(new Uint8Array([1]));
    }
    if (pathname === "/synthesize") {
      seen.synth = await req.json();
      return new Response(new Uint8Array([1, 2, 3]));
    }
    if (pathname === "/transcribe") {
      const form = await req.formData();
      const file = form.get("file");
      seen.speakers = form.get("speakers");
      seen.filename = file instanceof File ? file.name : undefined;
      return Response.json({ text: "hello" });
    }
    return new Response("nope", { status: 500 });
  },
});
afterAll(() => server.stop(true));

const client = createSpeechClient(`${server.url}`);

/** A URL nothing listens on: a server bound to a free port, then stopped. */
const closed = Bun.serve({ port: 0, fetch: () => new Response() });
const closedUrl = `${closed.url}`.replace(/\/$/, "");
await closed.stop(true);

describe("createSpeechClient", () => {
  it("reads health", async () => {
    expect(unwrapOk(await client.health())).toMatchObject({
      tts: "ready",
      stt: "unavailable",
      tts_backend: "kokoro",
      stt_backend: null,
    });
  });

  it("aborts health when the signal times out during response read", async () => {
    const slow = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(new ReadableStream({ start() {} }), {
          headers: { "Content-Type": "application/json" },
        }),
    });
    try {
      const r = await createSpeechClient(`${slow.url}`).health({
        signal: AbortSignal.timeout(50),
      });
      expect(isErr(r) && r.error.kind).toBe("SpeechError");
    } finally {
      await slow.stop(true);
    }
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

  it("sends the speed for a saved voice only when one is set", async () => {
    unwrapOk(await client.synthesizeVoice("af_sky", "hi", { speed: 1.5 }));
    expect(seen.synth).toEqual({ text: "hi", voice_settings: { speed: 1.5 } });
    unwrapOk(await client.synthesizeVoice("af_sky", "hi"));
    expect(seen.synth).toEqual({ text: "hi" });
  });

  it("asks for a voice by id, strictly when told to", async () => {
    unwrapOk(await client.synthesizeVoice("a/b", "hi", { strict: true }));
    expect(seen.url).toBe(
      "/v1/text-to-speech/a%2Fb?output_format=wav_24000&strict=1",
    );
  });

  it("streams a voice as PCM", async () => {
    const stream = unwrapOk(await client.streamVoice("af_sky", "hi"));
    expect(seen.url).toBe(
      "/v1/text-to-speech/af_sky/stream?output_format=pcm_24000",
    );
    const bytes = await new Response(stream).arrayBuffer();
    expect([...new Uint8Array(bytes)]).toEqual([1]);
  });

  it("gives up on a stream when its signal aborts", async () => {
    const signal = AbortSignal.abort();
    expect(isErr(await client.streamVoice("af_sky", "hi", { signal }))).toBe(
      true,
    );
  });

  it("aligns a text with its audio", async () => {
    const r = unwrapOk(await client.alignText(new Blob(["x"]), "hi"));
    expect(seen.text).toBe("hi");
    expect(r.words[0]?.start).toBe(0.1);
  });

  it("uploads with a format-hint filename", async () => {
    const blob = new Blob([new Uint8Array([0])], { type: "audio/wav" });
    expect(unwrapOk(await client.transcribe(blob)).text).toBe("hello");
    expect(seen.filename).toBe("recording.wav");
    expect(seen.speakers).toBeNull();
  });

  it("asks for speaker labels only when given speakers", async () => {
    const blob = new Blob([new Uint8Array([0])], { type: "audio/wav" });
    unwrapOk(await client.transcribe(blob, { speakers: [] }));
    expect(seen.speakers).toBe("[]");
    unwrapOk(await client.transcribe(blob, { speakers: [[0.5, 1]] }));
    expect(seen.speakers).toBe("[[0.5,1]]");
  });

  it("sends the API key on every request, and no key header without one", async () => {
    const keyed = createSpeechClient(`${server.url}`, { apiKey: "s3cret" });
    unwrapOk(await keyed.synthesize("hi"));
    expect(seen.key).toBe("s3cret");
    unwrapOk(await keyed.transcribe(new Blob([new Uint8Array([0])])));
    expect(seen.key).toBe("s3cret");
    unwrapOk(await client.listVoices());
    expect(seen.key).toBeNull();
  });

  it("tags a non-2xx response as SpeechError", async () => {
    const r = await createSpeechClient(`${server.url}nope`).listVoices();
    expect(isErr(r) && r.error.kind).toBe("SpeechError");
  });

  it.each([
    ["nothing listens", closedUrl, "ECONNREFUSED"],
    ["the host is unknown", "http://yappr.invalid:8000", "ENOTFOUND"],
  ])("reports an unreachable server when %s", async (_, url, code) => {
    const r = await createSpeechClient(url).health();
    if (!isErr(r)) throw new Error("expected an error");
    expect(r.error.message).toBe(`No Yappr server at ${url} (${code}).`);
    expect(r.error.cause).toBeInstanceOf(ServerUnreachableError);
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
