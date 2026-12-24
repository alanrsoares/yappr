import { isErr } from "@onrails/result";
import { createFormStore, defineFormContainer } from "@re-reduced/form";
import { createContainer, defineContainer } from "@re-reduced/react";
import { saveVoice, studioClient } from "../lib/api.js";
import {
  type ActiveMicRecorder,
  computeWaveformPeaks,
  decodeAudioBlob,
  encodeMonoWav,
  sliceAudioBufferToMono,
  startMicRecorder,
} from "../lib/audio.js";
import { CLIP_BUCKETS } from "../lib/clip.js";

/** Seconds of a new source selected by default. */
const DEFAULT_SLICE_SEC = 10;

/** More live bars than the view can show. */
const MAX_LEVELS = 240;
/** The meter reports every frame; the scrolling waveform needs 20 bars a second. */
const LEVEL_EVERY_MS = 50;

const NO_CLIP = "Record or upload an audio reference first.";

type CloneState = {
  audioBuffer: AudioBuffer | null;
  peaks: number[];
  sourceName: string;
  startSec: number;
  endSec: number;
  recording: boolean;
  recElapsed: number;
  /** The loudness of the recording so far, newest last. */
  levels: number[];
  autoTranscribe: boolean;
  transcribing: boolean;
  savedNotice: string | null;
  error: string | null;
};

const initialState: CloneState = {
  audioBuffer: null,
  peaks: [],
  sourceName: "",
  startSec: 0,
  endSec: 0,
  recording: false,
  recElapsed: 0,
  levels: [],
  autoTranscribe: true,
  transcribing: false,
  savedNotice: null,
  error: null,
};

const cloneContainer = defineContainer("clone-session", {
  state: initialState,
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
        transcribing: false,
      }),
    ),
    trimChanged: on<{ startSec: number; endSec: number }>(
      (_, { startSec, endSec }) => ({ startSec, endSec, transcribing: false }),
    ),
    recordingStarted: on(() => ({
      recording: true,
      recElapsed: 0,
      levels: [],
    })),
    recordingTicked: on<number>((_, recElapsed) => ({ recElapsed })),
    levelHeard: on<number>((s, level) => ({
      levels: [...s.levels, level].slice(-MAX_LEVELS),
    })),
    recordingEnded: on(() => ({ recording: false })),
    autoTranscribeSet: on<boolean>((_, autoTranscribe) => ({
      autoTranscribe,
    })),
    transcribeStarted: on(() => ({ error: null, transcribing: true })),
    transcribeSettled: on<string | null>((_, error) => ({
      transcribing: false,
      error,
    })),
    saved: on<string>((_, savedNotice) => ({ savedNotice })),
  }),
});

type CloneFormValues = {
  voiceName: string;
  transcript: string;
};

const voiceNameFromLabel = (label: string) =>
  label
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .slice(0, 32);

/**
 * Voice name + transcript form. `save` runs on a valid submit; the form owns
 * `isSubmitting`, so a second submit is ignored while one is in flight.
 */
const defineCloneForm = (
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

/** What the engine can do now. */
interface CloneEngine {
  clones: boolean;
  transcribes: boolean;
}

interface CloneSessionOptions {
  engine: () => CloneEngine;
  onSaved: (voiceId: string) => void;
  startMic?: typeof startMicRecorder;
  decode?: typeof decodeAudioBlob;
  transcribeClip?: typeof studioClient.transcribe;
  saveClip?: typeof saveVoice;
}

/**
 * One reference on its way to a saved voice: record or open it, trim it, get its words, save it.
 * The caller renders `state` and `form` and calls the rest in any order; the session drops
 * the result of work that a later step made stale.
 */
export function createCloneSession({
  engine,
  onSaved,
  startMic = startMicRecorder,
  decode = decodeAudioBlob,
  transcribeClip = studioClient.transcribe,
  saveClip = saveVoice,
}: CloneSessionOptions) {
  const state = createContainer(cloneContainer);
  const { actions } = state;

  // Each counts one kind of work. Work that ends with an old number is stale.
  let micRev = 0;
  let loadRev = 0;
  let transcriptRev = 0;

  let mic: ActiveMicRecorder | "starting" | null = null;
  let elapsedTimer: ReturnType<typeof setInterval> | undefined;
  let lastLevelAt = 0;
  // `loadRev` when the user last chose the recording. A file opened since then is newer.
  let micChosenAt = 0;

  /** The trimmed reference, or null without one. */
  const clip = (): Blob | null => {
    const buffer = state.get("audioBuffer");
    if (!buffer) return null;
    const { samples, sampleRate } = sliceAudioBufferToMono(
      buffer,
      state.get("startSec"),
      state.get("endSec"),
    );
    return samples.length > 0 ? encodeMonoWav(samples, sampleRate) : null;
  };

  const form = createFormStore(
    defineCloneForm(async (values) => {
      const audio = clip();
      if (!audio) return NO_CLIP;
      const name = values.voiceName.trim();
      const transcript = values.transcript.trim() || undefined;
      const res = await saveClip({ name, audio, transcript });
      if (isErr(res)) return res.error.message;
      actions.saved(`Saved ${name}. It is selected in your voices.`);
      // A second save needs a new name, so a repeated shortcut cannot duplicate the voice.
      // A name typed during the save is the next draft: keep it.
      if (form.get("values").voiceName === values.voiceName) {
        form.actions.setField({ name: "voiceName", value: "" });
      }
      onSaved(res.value.voice_id);
      return undefined;
    }),
  );

  const setTranscript = (value: string) =>
    form.actions.setField({ name: "transcript", value });

  // A transcript describes one exact clip: a new source or trim voids it.
  const voidTranscript = () => {
    transcriptRev++;
    setTranscript("");
  };

  const transcribe = async () => {
    const audio = clip();
    if (!audio || !engine().transcribes) return;
    const rev = ++transcriptRev;
    const before = form.get("values").transcript;
    actions.transcribeStarted();
    const heard = await transcribeClip(audio);
    if (rev !== transcriptRev) return;
    actions.transcribeSettled(isErr(heard) ? heard.error.message : null);
    // Words typed meanwhile are the user's own: they win.
    if (isErr(heard) || form.get("values").transcript !== before) return;
    setTranscript(heard.value.text.trim());
  };

  /** Make `blob` the reference. */
  const open = async (blob: Blob, label: string) => {
    actions.feedbackCleared();
    const rev = ++loadRev;
    const decoded = await decode(blob);
    if (rev !== loadRev) return;
    if (isErr(decoded)) {
      actions.failed(`Could not decode audio: ${decoded.error.message}`);
      return;
    }
    const buffer = decoded.value;
    const { samples } = sliceAudioBufferToMono(buffer, 0, buffer.duration);
    voidTranscript();
    actions.sourceLoaded({
      buffer,
      peaks: computeWaveformPeaks(samples, CLIP_BUCKETS),
      label,
    });
    if (!form.get("values").voiceName.trim()) {
      form.actions.setField({
        name: "voiceName",
        value: voiceNameFromLabel(label),
      });
    }
    if (state.get("autoTranscribe")) await transcribe();
  };

  const onLevel = (level: number) => {
    const now = performance.now();
    if (now - lastLevelAt < LEVEL_EVERY_MS) return;
    lastLevelAt = now;
    actions.levelHeard(level);
  };

  const record = async () => {
    const rev = ++micRev;
    micChosenAt = loadRev;
    mic = "starting";
    actions.feedbackCleared();
    const started = await startMic(onLevel);
    if (rev !== micRev) {
      if (!isErr(started)) started.value.cancel();
      return;
    }
    if (isErr(started)) {
      mic = null;
      actions.failed(started.error.message);
      return;
    }
    mic = started.value;
    actions.recordingStarted();
    const startedAt = Date.now();
    elapsedTimer = setInterval(
      () => actions.recordingTicked((Date.now() - startedAt) / 1000),
      100,
    );
    // It can end without `toggleRecord`: the microphone goes away. What it heard still
    // counts, unless the user opened a file meanwhile.
    const recorded = await started.value.recording;
    if (rev !== micRev) return;
    endRecording();
    if (isErr(recorded)) actions.failed(recorded.error.message);
    else if (micChosenAt === loadRev)
      await open(recorded.value, "Mic Recording");
  };

  const endRecording = () => {
    micRev++;
    mic = null;
    clearInterval(elapsedTimer);
    actions.recordingEnded();
  };

  /** Throw the recording away and free the microphone. Also call it when the view goes away. */
  const cancelRecord = () => {
    const active = mic;
    endRecording();
    if (active !== "starting") active?.cancel();
  };

  return {
    state,
    form,
    clip,
    open,
    transcribe,
    cancelRecord,
    /** Start to record, or stop and open what was recorded. */
    toggleRecord: () => {
      if (mic === null) void record();
      else if (mic !== "starting") {
        micChosenAt = loadRev;
        mic.stop();
      }
    },
    trim: (startSec: number, endSec: number) => {
      if (startSec === state.get("startSec") && endSec === state.get("endSec"))
        return;
      voidTranscript();
      actions.trimChanged({ startSec, endSec });
    },
    save: () => {
      if (!engine().clones || form.get("isSubmitting")) return;
      if (!state.get("audioBuffer")) {
        actions.failed(NO_CLIP);
        return;
      }
      actions.feedbackCleared();
      form.actions.submit();
    },
  };
}

export type CloneSession = ReturnType<typeof createCloneSession>;
