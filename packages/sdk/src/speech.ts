import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";

import {
  type HealthResponse,
  HealthResponseSchema,
  type SynthesizeRequestInput,
  SynthesizeRequestSchema,
  TranscribeResponseSchema,
  type VoicesResponse,
  VoicesResponseSchema,
} from "./schemas.js";

export const DEFAULT_SERVER_URL = "http://localhost:8000";

/** Failure from a Yappr server call (network, non-2xx, schema mismatch). */
export type SpeechError = TaggedError<"SpeechError">;

const toSpeechError = tagError("SpeechError");

export type SynthesizeOptions = Omit<SynthesizeRequestInput, "text">;

/** Filename hint so the server's decoder can sniff the format. */
export const filenameFor = (blob: Blob): string => {
  const type = blob.type.toLowerCase();
  if (type.includes("wav")) return "recording.wav";
  if (type.includes("webm")) return "recording.webm";
  if (type.includes("mp4") || type.includes("m4a")) return "recording.m4a";
  if (type.includes("ogg")) return "recording.ogg";
  if (type.includes("mpeg")) return "recording.mp3";
  return "recording.bin";
};

async function ok(res: Response, what: string): Promise<Response> {
  if (res.ok) return res;
  const body = await res.text();
  throw new Error(`${what} failed: ${res.status} ${body || res.statusText}`);
}

/** HTTP client for the Yappr server: health, voices, synthesize, transcribe. */
export function createSpeechClient(baseUrl = DEFAULT_SERVER_URL) {
  const url = (path: string) => `${baseUrl.replace(/\/+$/, "")}${path}`;
  return {
    /** Engine status and the loaded backends. */
    health: (): ResultAsync<HealthResponse, SpeechError> =>
      tryAsync(async () => {
        const res = await ok(await fetch(url("/health")), "Health");
        return HealthResponseSchema.parse(await res.json());
      }, toSpeechError),

    /** Voice ids the active engine accepts, plus its default voice. */
    listVoices: (): ResultAsync<VoicesResponse, SpeechError> =>
      tryAsync(async () => {
        const res = await ok(await fetch(url("/voices")), "List voices");
        return VoicesResponseSchema.parse(await res.json());
      }, toSpeechError),

    /** WAV bytes. Omit `voice` to use the engine's default voice. */
    synthesize: (
      text: string,
      options: SynthesizeOptions = {},
    ): ResultAsync<ArrayBuffer, SpeechError> =>
      tryAsync(async () => {
        const body = SynthesizeRequestSchema.parse({ text, ...options });
        const res = await ok(
          await fetch(url("/synthesize"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
          "Synthesize",
        );
        return res.arrayBuffer();
      }, toSpeechError),

    transcribe: (blob: Blob): ResultAsync<string, SpeechError> =>
      tryAsync(async () => {
        const form = new FormData();
        form.append("file", blob, filenameFor(blob));
        const res = await ok(
          await fetch(url("/transcribe"), { method: "POST", body: form }),
          "Transcribe",
        );
        return TranscribeResponseSchema.parse(await res.json()).text;
      }, toSpeechError),
  };
}

export type SpeechClient = ReturnType<typeof createSpeechClient>;
