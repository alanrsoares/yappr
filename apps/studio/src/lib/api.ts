import { err, ok, type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import {
  type AddVoiceResponse,
  createSpeechClient,
  type ElevenLabsVoice,
} from "@yappr/sdk/speech";

export type StudioApiError = TaggedError<"StudioApiError">;

const toApiError = tagError("StudioApiError");

export interface StudioMeta {
  /** Null when the proxy refused the page: it lost its launch secret. */
  serverUrl: string | null;
}

/** Speech client pointed at the local Studio `/api` reverse proxy. */
export const studioClient = createSpeechClient("/api");

/** Fetch local Studio metadata (resolved upstream Yappr server URL). */
export const fetchStudioMeta = (): ResultAsync<StudioMeta, StudioApiError> =>
  tryAsync(async () => {
    const res = await fetch("/api/_studio");
    if (res.status === 401) return { serverUrl: null };
    if (!res.ok) throw new Error(`Studio meta failed: ${res.status}`);
    const data = (await res.json()) as { serverUrl?: unknown };
    return {
      serverUrl:
        typeof data.serverUrl === "string"
          ? data.serverUrl
          : "http://localhost:8000",
    };
  }, toApiError);

type SaveVoiceInput = {
  name: string;
  audio: Blob;
  transcript?: string;
  design?: string;
};

/**
 * Whether the bank holds `id` with the transcript and design that were sent.
 * An older server returns a voice id but drops fields it does not know.
 */
export function persistedAsSent(
  voices: readonly ElevenLabsVoice[],
  id: string,
  input: Pick<SaveVoiceInput, "transcript" | "design">,
) {
  const saved = voices.find((v) => v.voice_id === id && v.source === "cloned");
  const sent = (s?: string) => s?.trim() || undefined;
  return (
    saved !== undefined &&
    (!sent(input.transcript) || saved.transcript === sent(input.transcript)) &&
    (!sent(input.design) || saved.design === sent(input.design))
  );
}

/** Save a voice, then confirm from the bank that the server stored what was sent. */
export const saveVoice = (input: SaveVoiceInput) =>
  studioClient
    .addVoice(input)
    .flatMap((added) =>
      studioClient
        .listStudioVoices({ all: true, metadata: true })
        .flatMap(({ voices }) =>
          persistedAsSent(voices, added.voice_id, input)
            ? ok<AddVoiceResponse>(added)
            : err(
                toApiError(
                  `Server returned ${added.voice_id} but did not store the submitted fields; update the Yappr server.`,
                ),
              ),
        ),
    );
