import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, toError } from "@yappr/lib/result";
import { DEFAULT_SPEED, DEFAULT_VOICE } from "@yappr/sdk/defaults";

import type { SpeakOptions } from "../../types.js";
import { type AudioRuntime, getDefaultAudioRuntime } from "./audio-runtime.js";

/** Any audio-path failure: SDK tagged errors or a plain `Error` from file IO. */
type AudioError = TaggedError<string> | Error;

export const listVoices = () => getDefaultAudioRuntime().tts.listVoices();

export const speak = (
  text: string,
  options: SpeakOptions = {},
  runtime: AudioRuntime = getDefaultAudioRuntime(),
): ResultAsync<void, AudioError> => {
  const {
    voice = DEFAULT_VOICE,
    speed = DEFAULT_SPEED,
    play = true,
    reference,
  } = options;
  const { outputWav } = runtime.paths;
  return runtime.tts
    .synthesize(text, { voice, speed, ...(reference ? { reference } : {}) })
    .flatMap((audio) =>
      tryAsync(() => runtime.writeArrayBuffer(outputWav, audio), toError),
    )
    .flatMap(() =>
      tryAsync(
        () => (play ? runtime.playback.playWav(outputWav) : Promise.resolve()),
        toError,
      ),
    );
};

interface RecordAndTranscribeOptions {
  deviceIndex?: number;
  recordSignal: AbortSignal;
  runtime?: AudioRuntime;
}

export function recordAndTranscribe({
  deviceIndex = 0,
  recordSignal,
  runtime = getDefaultAudioRuntime(),
}: RecordAndTranscribeOptions): ResultAsync<string, AudioError> {
  const { inputWav } = runtime.paths;
  return runtime.recorder
    .record(inputWav, deviceIndex, { signal: recordSignal })
    .flatMap(() => runtime.tts.transcribe(Bun.file(inputWav)))
    .map((t) => t?.trim() ?? "");
}
