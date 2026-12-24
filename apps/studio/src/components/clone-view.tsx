import {
  MicrophoneIcon,
  PlayIcon,
  StopIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useField } from "@re-reduced/form/react";
import { useStoreValues } from "@re-reduced/react";
import tw from "@styled-cva/react";
import type { ChangeEvent, DragEvent, FC } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { formatTimecode } from "../lib/audio.js";
import { lengthAdvice } from "../lib/trim.js";
import { type CloneSession, createCloneSession } from "../state/clone.js";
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

const DropZone = tw.section(
  "mx-auto flex w-full max-w-[52rem] flex-col gap-6 rounded-lg",
  {
    variants: {
      $over: "outline-2 outline-offset-8 outline-ink outline-dashed",
    },
  },
);

export type CloneShortcuts = Pick<
  CloneSession,
  "toggleRecord" | "cancelRecord" | "save"
>;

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

  const latest = useRef({ clones: false, transcribes: false, onVoiceSaved });
  latest.current = {
    clones: canClone && !offline,
    transcribes: sttReady && !offline,
    onVoiceSaved,
  };
  const [session] = useState(() =>
    createCloneSession({
      engine: () => latest.current,
      onSaved: (voiceId) => latest.current.onVoiceSaved(voiceId),
    }),
  );
  useEffect(() => session.cancelRecord, [session]);
  shortcutsRef.current = session;

  const {
    audioBuffer,
    peaks,
    sourceName,
    startSec,
    endSec,
    recording,
    recElapsed,
    levels,
    autoTranscribe,
    transcribing,
    savedNotice,
    error,
  } = useStoreValues(session.state);
  const voiceName = useField(session.form, "voiceName");
  const transcript = useField(session.form, "transcript");
  const { isSubmitting: saving, formError } = useStoreValues(session.form);
  const [dragOver, setDragOver] = useState(false);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void session.open(file, file.name);
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void session.open(file, file.name);
  };

  const handlePreviewSlice = () => {
    const wav = session.clip();
    if (!wav) return;
    onPlay({
      id: "clone-preview",
      label: `${sourceName || "Clip"}, trimmed`,
      voiceId: null,
      text: transcript.value.trim() || undefined,
      peaks: peaks.slice(
        Math.floor((startSec / (audioBuffer?.duration || 1)) * peaks.length),
        Math.ceil((endSec / (audioBuffer?.duration || 1)) * peaks.length),
      ),
      url: URL.createObjectURL(wav),
      ephemeral: true,
      filename: "reference.wav",
    });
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
            onClick={session.toggleRecord}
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
              onChangeTrim={session.trim}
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
              onChange={(e) =>
                session.state.actions.autoTranscribeSet(e.target.checked)
              }
              type="checkbox"
            />
            Transcribe new recordings
          </label>
          <Button
            disabled={!audioBuffer || !sttReady || offline || transcribing}
            onClick={() => void session.transcribe()}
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
          session.save();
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
