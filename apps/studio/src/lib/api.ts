import { err, ok, type ResultAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import {
  type AddVoiceResponse,
  createSpeechClient,
  type ElevenLabsVoice,
  type SpeechClient,
  type SpeechError,
} from "@yappr/sdk/speech";

export type StudioApiError = TaggedError<"StudioApiError">;

const toApiError = tagError("StudioApiError");

/** Speech client pointed at the local Studio `/api` reverse proxy. */
export const studioClient = createSpeechClient("/api");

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

/**
 * Save a voice, then confirm from the bank that the server stored what was sent.
 * An error means that a new try is safe: when only the check fails, the voice is saved.
 */
export const saveVoice = (
  input: SaveVoiceInput,
  client: Pick<SpeechClient, "addVoice" | "listStudioVoices"> = studioClient,
): ResultAsync<AddVoiceResponse, SpeechError | StudioApiError> =>
  client.addVoice(input).flatMap((added) =>
    client
      .listStudioVoices({ all: true, metadata: true })
      .map(({ voices }) => persistedAsSent(voices, added.voice_id, input))
      .recover(() => ok(true))
      .flatMap((stored) =>
        stored
          ? ok(added)
          : err(
              toApiError(
                `Server returned ${added.voice_id} but did not store the submitted fields; update the Yappr server.`,
              ),
            ),
      ),
  );
