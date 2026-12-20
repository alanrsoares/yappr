import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import { createSpeechClient } from "@yappr/sdk/speech";

export type StudioApiError = TaggedError<"StudioApiError">;

const toApiError = tagError("StudioApiError");

export interface StudioMeta {
  serverUrl: string;
}

/** Speech client pointed at the local Studio `/api` reverse proxy. */
export const studioClient = createSpeechClient("/api");

/** Fetch local Studio metadata (resolved upstream Yappr server URL). */
export const fetchStudioMeta = (): ResultAsync<StudioMeta, StudioApiError> =>
  tryAsync(async () => {
    const res = await fetch("/api/_studio");
    if (!res.ok) throw new Error(`Studio meta failed: ${res.status}`);
    const data = (await res.json()) as { serverUrl?: unknown };
    return {
      serverUrl:
        typeof data.serverUrl === "string"
          ? data.serverUrl
          : "http://localhost:8000",
    };
  }, toApiError);
