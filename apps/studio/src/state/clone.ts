import { defineFormContainer } from "@re-reduced/form";
import { defineContainer } from "@re-reduced/react";

/** Seconds of a new source selected by default. */
const DEFAULT_SLICE_SEC = 10;

/** Clone deck session: reference source, trim slice and recording. */
type CloneSession = {
  audioBuffer: AudioBuffer | null;
  peaks: number[];
  sourceName: string;
  startSec: number;
  endSec: number;
  playheadSec: number | null;
  recording: boolean;
  recElapsed: number;
  transcribing: boolean;
  savedNotice: string | null;
  error: string | null;
};

const initialSession: CloneSession = {
  audioBuffer: null,
  peaks: [],
  sourceName: "",
  startSec: 0,
  endSec: 0,
  playheadSec: null,
  recording: false,
  recElapsed: 0,
  transcribing: false,
  savedNotice: null,
  error: null,
};

export const cloneSessionContainer = defineContainer("clone-session", {
  state: initialSession,
  actions: (on) => ({
    feedbackCleared: on(() => ({ error: null, savedNotice: null })),
    failed: on<string>((_, error) => ({ error })),
    sourceLoaded: on<{ buffer: AudioBuffer; peaks: number[]; label: string }>(
      (_, { buffer, peaks, label }) => ({
        audioBuffer: buffer,
        peaks,
        sourceName: label,
        startSec: 0,
        endSec: Math.min(buffer.duration, DEFAULT_SLICE_SEC),
        playheadSec: null,
        transcribing: false,
      }),
    ),
    trimChanged: on<{ startSec: number; endSec: number }>(
      (_, { startSec, endSec }) => ({ startSec, endSec, transcribing: false }),
    ),
    playheadMoved: on<number | null>((_, playheadSec) => ({ playheadSec })),
    recordingStarted: on(() => ({ recording: true, recElapsed: 0 })),
    recordingTicked: on<number>((_, recElapsed) => ({ recElapsed })),
    recordingStopped: on(() => ({ recording: false })),
    recordingCancelled: on(() => ({ recording: false, recElapsed: 0 })),
    transcribeStarted: on(() => ({ error: null, transcribing: true })),
    transcribeSettled: on<string | null>((_, error) => ({
      transcribing: false,
      error,
    })),
    saved: on<string>((_, savedNotice) => ({ savedNotice })),
  }),
});

export type CloneFormValues = {
  voiceName: string;
  transcript: string;
};

export const voiceNameFromLabel = (label: string) =>
  label
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .slice(0, 32);

/**
 * Voice name + transcript form. `save` runs on a valid submit; the form owns
 * `isSubmitting`, so a second submit is ignored while one is in flight.
 */
export const defineCloneForm = (
  save: (values: Readonly<CloneFormValues>) => Promise<string | undefined>,
) =>
  defineFormContainer("clone-form", {
    defaultValues: { voiceName: "", transcript: "" } as CloneFormValues,
    validators: {
      fields: {
        voiceName: {
          onSubmit: (v) =>
            v.trim() ? undefined : "Enter a name for this voice.",
        },
      },
    },
    onSubmit: async (values, { actions }) => {
      actions.setFormError(await save(values));
    },
  });
