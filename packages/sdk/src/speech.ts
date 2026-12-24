import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";

import {
  type AddVoiceResponse,
  AddVoiceResponseSchema,
  type DeleteVoiceResponse,
  DeleteVoiceResponseSchema,
  type ElevenLabsVoice,
  type ElevenLabsVoicesResponse,
  ElevenLabsVoicesResponseSchema,
  type HealthResponse,
  HealthResponseSchema,
  type SynthesizeRequestInput,
  SynthesizeRequestSchema,
  TranscribeResponseSchema,
  type Transcript,
  type Voiceprints,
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

/** fetch error codes that mean nothing answers at the address: refused, unknown host, unreachable network. */
const UNREACHABLE = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
]);

/** A SpeechError's cause when no server answers at the base URL, so callers can add their own hint. */
export class ServerUnreachableError extends Error {}

export interface SpeechClientOptions {
  /** Sent as `xi-api-key` when the server sets `api_key`. */
  apiKey?: string;
}

/** HTTP client for the Yappr server: health, voices, synthesize, transcribe. */
export function createSpeechClient(
  baseUrl = DEFAULT_SERVER_URL,
  { apiKey }: SpeechClientOptions = {},
) {
  const base = baseUrl.replace(/\/+$/, "");
  /** fetch a server path; an unreachable server becomes a ServerUnreachableError naming the URL. */
  const send = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (apiKey) headers.set("xi-api-key", apiKey);
    return fetch(`${base}${path}`, { ...init, headers }).catch((e: unknown) => {
      const code = e instanceof Error && "code" in e ? String(e.code) : "";
      if (!UNREACHABLE.has(code)) throw e;
      throw new ServerUnreachableError(
        `No Yappr server at ${base} (${code}).`,
        {
          cause: e,
        },
      );
    });
  };
  return {
    /** Engine status and the loaded backends. */
    health: (options?: {
      signal?: AbortSignal;
    }): ResultAsync<HealthResponse, SpeechError> =>
      tryAsync(async () => {
        const res = await ok(
          await send("/health", { signal: options?.signal }),
          "Health",
        );
        return HealthResponseSchema.parse(await res.json());
      }, toSpeechError),

    /** Voice ids the active engine accepts, plus its default voice. */
    listVoices: (options?: {
      signal?: AbortSignal;
    }): ResultAsync<VoicesResponse, SpeechError> =>
      tryAsync(async () => {
        const res = await ok(
          await send("/voices", { signal: options?.signal }),
          "List voices",
        );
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
          await send("/synthesize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
          "Synthesize",
        );
        return res.arrayBuffer();
      }, toSpeechError),

    /**
     * Transcribe a recording. Pass `speakers` to label who speaks: `[]` for a new
     * recording, then the `speakers` of the last response for each next chunk. A
     * server without speaker labels ignores it and returns no `segments`.
     */
    transcribe: (
      blob: Blob,
      { speakers }: { speakers?: Voiceprints } = {},
    ): ResultAsync<Transcript, SpeechError> =>
      tryAsync(async () => {
        const form = new FormData();
        form.append("file", blob, filenameFor(blob));
        if (speakers) form.append("speakers", JSON.stringify(speakers));
        const res = await ok(
          await send("/transcribe", { method: "POST", body: form }),
          "Transcribe",
        );
        return TranscribeResponseSchema.parse(await res.json());
      }, toSpeechError),

    /**
     * List engine and saved voices. `all` includes saved voices on non-cloning
     * engines; `metadata` includes their transcript and design prompt.
     */
    listStudioVoices: (options?: {
      all?: boolean;
      metadata?: boolean;
      signal?: AbortSignal;
    }): ResultAsync<ElevenLabsVoicesResponse, SpeechError> =>
      tryAsync(async () => {
        const params = new URLSearchParams();
        if (options?.all) params.set("all", "1");
        if (options?.metadata) params.set("metadata", "1");
        const query = params.size ? `?${params}` : "";
        const res = await ok(
          await send(`/v1/voices${query}`, { signal: options?.signal }),
          "List studio voices",
        );
        return ElevenLabsVoicesResponseSchema.parse(await res.json());
      }, toSpeechError),

    /** Save a cloned or frozen designed voice to the server's VoiceStore. */
    addVoice: (options: {
      name: string;
      audio: Blob;
      transcript?: string;
      design?: string;
    }): ResultAsync<AddVoiceResponse, SpeechError> =>
      tryAsync(async () => {
        const form = new FormData();
        form.append("name", options.name);
        form.append("files", options.audio, filenameFor(options.audio));
        if (options.transcript?.trim()) {
          form.append("transcript", options.transcript.trim());
        }
        if (options.design?.trim()) {
          form.append("design", options.design.trim());
        }
        const res = await ok(
          await send("/v1/voices/add", { method: "POST", body: form }),
          "Add voice",
        );
        return AddVoiceResponseSchema.parse(await res.json());
      }, toSpeechError),

    /** Delete a saved voice by id. */
    deleteVoice: (
      voiceId: string,
    ): ResultAsync<DeleteVoiceResponse, SpeechError> =>
      tryAsync(async () => {
        const res = await ok(
          await send(`/v1/voices/${encodeURIComponent(voiceId)}`, {
            method: "DELETE",
          }),
          "Delete voice",
        );
        return DeleteVoiceResponseSchema.parse(await res.json());
      }, toSpeechError),

    /** Fetch the saved reference WAV for a cloned voice. */
    voiceSample: (voiceId: string): ResultAsync<ArrayBuffer, SpeechError> =>
      tryAsync(async () => {
        const res = await ok(
          await send(`/v1/voices/${encodeURIComponent(voiceId)}/sample`),
          "Voice sample",
        );
        return res.arrayBuffer();
      }, toSpeechError),

    /** Synthesize text using any voice id (engine or saved cloned voice) via the ElevenLabs route. */
    synthesizeVoice: (
      voiceId: string,
      text: string,
      // `strict` 404s an unknown id instead of falling back to the default voice.
      options?: { outputFormat?: string; strict?: boolean; speed?: number },
    ): ResultAsync<ArrayBuffer, SpeechError> =>
      tryAsync(async () => {
        const fmt = options?.outputFormat ?? "wav_24000";
        const strict = options?.strict ? "&strict=1" : "";
        const res = await ok(
          await send(
            `/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(fmt)}${strict}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text,
                ...(options?.speed
                  ? { voice_settings: { speed: options.speed } }
                  : {}),
              }),
            },
          ),
          "Synthesize voice",
        );
        return res.arrayBuffer();
      }, toSpeechError),
  };
}

export type {
  AddVoiceResponse,
  DeleteVoiceResponse,
  ElevenLabsVoice,
  ElevenLabsVoicesResponse,
  HealthResponse,
  Transcript,
  Voiceprints,
};
export type SpeechClient = ReturnType<typeof createSpeechClient>;
