import { isErr } from "@onrails/result";
import {
  MicrophoneIcon,
  PlayIcon,
  StopIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useField, useFormContainer } from "@re-reduced/form/react";
import { useContainer, useStoreValues } from "@re-reduced/react";
import tw from "@styled-cva/react";
import type { ChangeEvent, DragEvent, FC } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { saveVoice, studioClient } from "../lib/api.js";
import {
  type ActiveMicRecorder,
  computeWaveformPeaks,
  decodeAudioBlob,
  encodeMonoWav,
  formatTimecode,
  sliceAudioBufferToMono,
  startMicRecorder,
} from "../lib/audio.js";
import { CLIP_BUCKETS } from "../lib/clip.js";
import { lengthAdvice } from "../lib/trim.js";
import {
  type CloneFormValues,
  cloneSessionContainer,
  defineCloneForm,
  voiceNameFromLabel,
} from "../state/clone.js";
import type { Track } from "../state/studio.js";
import { Bars } from "./bars.js";
import {
  Button,
  Hint,
  Input,
  Kbd,
  Label,
  Mono,
  Notice,
  Textarea,
} from "./ui.js";
import { Waveform } from "./waveform.js";

/** More live bars than the column can show. */
const MAX_LEVELS = 240;

const DropZone = tw.section(
  "mx-auto flex w-full max-w-[52rem] flex-col gap-6 rounded-lg",
  {
    variants: {
      $over: "outline-2 outline-offset-8 outline-ink outline-dashed",
    },
  },
);

export interface CloneShortcuts {
  toggleRecord: () => void;
  cancelRecord: () => void;
  save: () => void;
}

interface CloneViewProps {
  canClone: boolean;
  sttReady: boolean;
  offline: boolean;
  /** Name of the loaded engine, or null while it is unknown. */
  engine: string | null;
  onVoiceSaved: (voiceId: string) => void;
  onPlay: (track: Track) => void;
  onRecording: (recording: boolean) => void;
  shortcutsRef: { current: CloneShortcuts | null };
}

export const CloneView: FC<CloneViewProps> = ({
  canClone,
  sttReady,
  offline,
  engine,
  onVoiceSaved,
  onPlay,
  onRecording,
  shortcutsRef,
}) => {
  const transcriptId = useId();
  const voiceNameId = useId();

  const session = useContainer(cloneSessionContainer);
  const {
    audioBuffer,
    peaks,
    sourceName,
    startSec,
    endSec,
    recording,
    recElapsed,
    transcribing,
    savedNotice,
    error,
  } = useStoreValues(session);
  const sa = session.actions;

  const [autoTranscribe, setAutoTranscribe] = useState(true);
  const [levels, setLevels] = useState<number[]>([]);
  const lastLevelRef = useRef(0);
  const [dragOver, setDragOver] = useState(false);
  const recorderRef = useRef<ActiveMicRecorder | null>(null);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Bumped when the source or trim changes; older transcripts and loads are dropped.
  const sliceRevRef = useRef(0);
  const transcribeReqRef = useRef(0);
  const loadReqRef = useRef(0);
  const micStartingRef = useRef(false);
  const mountedRef = useRef(true);

  // The meter reports every frame; the scrolling waveform needs 20 bars a second.
  const pushLevel = useCallback((level: number) => {
    const now = performance.now();
    if (now - lastLevelRef.current < 50) return;
    lastLevelRef.current = now;
    setLevels((prev) => [...prev, level].slice(-MAX_LEVELS));
  }, []);

  const buildTrimmedWav = useCallback((): Blob | null => {
    const buf = session.get("audioBuffer");
    if (!buf) return null;
    const { samples, sampleRate } = sliceAudioBufferToMono(
      buf,
      session.get("startSec"),
      session.get("endSec"),
    );
    if (samples.length === 0) return null;
    return encodeMonoWav(samples, sampleRate);
  }, [session]);

  // Latest save closure; the form calls it on a valid submit.
  const saveRef = useRef<
    (values: Readonly<CloneFormValues>) => Promise<string | undefined>
  >(async () => undefined);
  saveRef.current = async (values) => {
    const wav = buildTrimmedWav();
    if (!wav) return "Record or upload an audio reference first.";
    const name = values.voiceName.trim();
    const res = await saveVoice({
      name,
      audio: wav,
      transcript: values.transcript.trim() || undefined,
    });
    if (isErr(res)) return res.error.message;
    sa.saved(`Saved ${name}. It is selected in your voices.`);
    // A second save needs a new name, so a repeated shortcut cannot duplicate the voice.
    // A name typed during the save is the next draft: keep it.
    if (form.get("values").voiceName === values.voiceName)
      form.actions.setField({ name: "voiceName", value: "" });
    onVoiceSaved(res.value.voice_id);
    return undefined;
  };
  const [formDef] = useState(() =>
    defineCloneForm((values) => saveRef.current(values)),
  );
  const form = useFormContainer(formDef);
  const voiceName = useField(form, "voiceName");
  const transcript = useField(form, "transcript");
  const { isSubmitting: saving, formError } = useStoreValues(form);

  // A transcript describes one exact slice: any source or trim change voids it.
  const invalidateSlice = useCallback(() => {
    sliceRevRef.current++;
    transcribeReqRef.current++;
    form.actions.setField({ name: "transcript", value: "" });
  }, [form]);

  const runTranscribe = useCallback(
    async (wavBlob: Blob) => {
      if (!sttReady || offline) return;
      const rev = sliceRevRef.current;
      const req = ++transcribeReqRef.current;
      sa.transcribeStarted();
      const res = await studioClient.transcribe(wavBlob);
      if (req !== transcribeReqRef.current || rev !== sliceRevRef.current) {
        return;
      }
      if (isErr(res)) {
        sa.transcribeSettled(res.error.message);
        return;
      }
      sa.transcribeSettled(null);
      form.actions.setField({
        name: "transcript",
        value: res.value.text.trim(),
      });
    },
    [form, sa, sttReady, offline],
  );

  const loadBlob = useCallback(
    async (blob: Blob, label: string) => {
      sa.feedbackCleared();
      const req = ++loadReqRef.current;
      const decoded = await decodeAudioBlob(blob);
      if (req !== loadReqRef.current) return;
      if (isErr(decoded)) {
        sa.failed(`Could not decode audio: ${decoded.error.message}`);
        return;
      }
      const buffer = decoded.value;
      const { samples } = sliceAudioBufferToMono(buffer, 0, buffer.duration);
      invalidateSlice();
      sa.sourceLoaded({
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
      if (autoTranscribe && sttReady && !offline) {
        const wav = buildTrimmedWav();
        if (wav) await runTranscribe(wav);
      }
    },
    [
      autoTranscribe,
      buildTrimmedWav,
      form,
      invalidateSlice,
      offline,
      runTranscribe,
      sa,
      sttReady,
    ],
  );

  const stopRecordingTimer = useCallback(() => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
  }, []);

  const handleToggleRecord = useCallback(async () => {
    const active = recorderRef.current;
    if (session.get("recording") && active) {
      stopRecordingTimer();
      recorderRef.current = null;
      sa.recordingStopped();
      const stopped = await active.stop();
      if (isErr(stopped)) {
        sa.failed(stopped.error.message);
        return;
      }
      await loadBlob(stopped.value, "Mic Recording");
      return;
    }
    if (micStartingRef.current || active) return;
    sa.feedbackCleared();
    setLevels([]);
    micStartingRef.current = true;
    const started = await startMicRecorder(pushLevel);
    micStartingRef.current = false;
    if (isErr(started)) {
      if (mountedRef.current) sa.failed(started.error.message);
      return;
    }
    if (!mountedRef.current) {
      started.value.cancel();
      return;
    }
    recorderRef.current = started.value;
    sa.recordingStarted();
    const startedAt = Date.now();
    recTimerRef.current = setInterval(() => {
      sa.recordingTicked((Date.now() - startedAt) / 1000);
    }, 100);
  }, [loadBlob, sa, session, stopRecordingTimer]);

  const handleCancelRecord = useCallback(() => {
    if (!session.get("recording") || !recorderRef.current) return;
    stopRecordingTimer();
    recorderRef.current.cancel();
    recorderRef.current = null;
    sa.recordingCancelled();
  }, [sa, session, stopRecordingTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRecordingTimer();
      recorderRef.current?.cancel();
    };
  }, [stopRecordingTimer]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void loadBlob(file, file.name);
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void loadBlob(file, file.name);
  };

  const handleTrimChange = (start: number, end: number) => {
    if (start === startSec && end === endSec) return;
    invalidateSlice();
    sa.trimChanged({ startSec: start, endSec: end });
  };

  const handlePreviewSlice = () => {
    const wav = buildTrimmedWav();
    if (!wav) return;
    onPlay({
      id: "clone-preview",
      label: `${sourceName || "Clip"}, trimmed`,
      voiceId: null,
      text: form.get("values").transcript.trim() || undefined,
      peaks: peaks.slice(
        Math.floor((startSec / (audioBuffer?.duration || 1)) * peaks.length),
        Math.ceil((endSec / (audioBuffer?.duration || 1)) * peaks.length),
      ),
      url: URL.createObjectURL(wav),
      ephemeral: true,
      filename: "reference.wav",
    });
  };

  const handleManualTranscribe = () => {
    const wav = buildTrimmedWav();
    if (wav) void runTranscribe(wav);
  };

  const handleSaveVoice = useCallback(() => {
    if (!canClone || offline || form.get("isSubmitting")) return;
    if (!session.get("audioBuffer")) {
      sa.failed("Record or upload an audio reference first.");
      return;
    }
    sa.feedbackCleared();
    form.actions.submit();
  }, [canClone, form, offline, sa, session]);

  shortcutsRef.current = {
    toggleRecord: () => void handleToggleRecord(),
    cancelRecord: handleCancelRecord,
    save: handleSaveVoice,
  };

  useEffect(() => onRecording(recording), [onRecording, recording]);

  const shownError = error ?? formError ?? voiceName.error;

  const blocked = !canClone || offline || saving || !audioBuffer;

  return (
    <DropZone
      $over={dragOver}
      aria-label="Clone a voice"
      onDragLeave={() => setDragOver(false)}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDrop={handleDrop}
    >
      {!offline && engine && !canClone && (
        <Notice
          detail="Set `tts_backend` in config.toml to an engine that clones, then run `yappr setup`. You can still record, trim and transcribe here."
          title={`${engine} cannot clone voices`}
          tone="info"
        />
      )}

      <div className="flex flex-col items-center gap-5 rounded-2xl border border-dashed border-line px-4 py-10 text-center">
        <div>
          <h2 className="text-lg font-medium">Record or open a voice</h2>
          <Hint>
            5 to 10 seconds of one person speaking clearly, with no music.
          </Hint>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            $look={recording ? "alert" : "plain"}
            $size="md"
            onClick={() => void handleToggleRecord()}
            type="button"
          >
            {recording ? (
              <StopIcon size={18} weight="fill" />
            ) : (
              <MicrophoneIcon size={18} />
            )}
            {recording ? "Stop recording" : "Record"}
            <Kbd>R</Kbd>
          </Button>
          <label className="inline-flex h-10 items-center gap-2 rounded-lg border border-line px-4 text-sm font-medium transition-colors duration-150 hover:bg-raised has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink">
            <UploadSimpleIcon size={18} />
            Open a file
            <input
              accept="audio/*"
              className="sr-only"
              onChange={handleFileChange}
              type="file"
            />
          </label>
          {recording ? (
            <Mono className="text-ink">{formatTimecode(recElapsed)}</Mono>
          ) : (
            <span className="text-muted">or drop one here</span>
          )}
        </div>
      </div>

      {recording ? (
        <Bars className="h-32 w-full" live peaks={levels} />
      ) : (
        audioBuffer && (
          <div className="flex flex-col gap-2">
            <Waveform
              duration={audioBuffer.duration}
              endSec={endSec}
              onChangeTrim={handleTrimChange}
              peaks={peaks}
              startSec={startSec}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button onClick={handlePreviewSlice} type="button">
                <PlayIcon size={16} />
                Play clip
              </Button>
              <Mono>
                {formatTimecode(startSec)} to {formatTimecode(endSec)}
              </Mono>
              <span className="text-muted">
                {lengthAdvice(endSec - startSec)}
              </span>
            </div>
          </div>
        )
      )}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Label htmlFor={transcriptId}>Words in the clip</Label>
          <label className="ml-auto flex items-center gap-2 text-muted">
            <input
              checked={autoTranscribe}
              onChange={(e) => setAutoTranscribe(e.target.checked)}
              type="checkbox"
            />
            Transcribe new recordings
          </label>
          <Button
            disabled={!audioBuffer || !sttReady || offline || transcribing}
            onClick={handleManualTranscribe}
            title={sttReady ? undefined : "No speech-to-text engine is loaded"}
            type="button"
          >
            {transcribing ? "Transcribing…" : "Transcribe"}
          </Button>
        </div>
        <Textarea
          id={transcriptId}
          onChange={(e) => transcript.onChange(e.target.value)}
          placeholder="Correct the words here before you save: they guide the clone"
          rows={3}
          value={transcript.value}
        />
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          handleSaveVoice();
        }}
      >
        <Label htmlFor={voiceNameId}>Voice name</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            className="min-w-0 flex-1"
            id={voiceNameId}
            onChange={(e) => voiceName.onChange(e.target.value)}
            value={voiceName.value}
          />
          <Button $look="primary" $size="md" disabled={blocked} type="submit">
            {saving ? "Saving…" : "Save voice"}
            <Kbd>⌘⏎</Kbd>
          </Button>
        </div>
        {shownError ? (
          <p className="break-words text-alert" role="alert">
            {shownError}
          </p>
        ) : (
          savedNotice && <p role="status">{savedNotice}</p>
        )}
      </form>
    </DropZone>
  );
};
