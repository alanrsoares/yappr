import { isErr } from "@onrails/result";
import {
  CheckCircleIcon,
  FloppyDiskIcon,
  MicrophoneIcon,
  PlayIcon,
  StopIcon,
  TextAaIcon,
  UploadSimpleIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import type { ChangeEvent, DragEvent, FC } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { studioClient } from "../lib/api.js";
import {
  type ActiveMicRecorder,
  computeWaveformPeaks,
  decodeAudioBlob,
  encodeMonoWav,
  formatTimecode,
  sliceAudioBufferToMono,
  startMicRecorder,
} from "../lib/audio.js";
import type { PlaybackTrack } from "./playback-bar.js";
import { SevenSegmentDisplay } from "./seven-segment.js";
import {
  BoxedSubLabel,
  type ChassisTheme,
  DeckPanel,
  GuardrailBanner,
  HardwareButton,
  LedLens,
  OledScreen,
  SilkscreenLabel,
  StudioInput,
  StudioTextarea,
} from "./tui-frame.js";
import { Waveform } from "./waveform.js";

interface CloneViewProps {
  chassisTheme: ChassisTheme;
  autoTranscribe: boolean;
  canClone: boolean;
  sttReady: boolean;
  offline: boolean;
  engineName: string;
  onVoiceSaved: (voiceId: string, name: string) => void;
  onPlayTrack: (track: PlaybackTrack) => void;
  registerShortcuts: (handlers: {
    toggleRecord: () => void;
    cancelRecord: () => void;
    primaryAction: () => void;
  }) => void;
}

const WAVEFORM_BUCKETS = 120;
const ACCEPTED_FORMATS = ["WAV", "MP3", "M4A", "OGG", "FLAC", "WEBM"] as const;

function formatSevenSegSec(sec: number): string {
  const clamped = Math.min(999.9, Math.max(0, sec));
  if (clamped >= 100) return clamped.toFixed(0).padStart(4, "0");
  return clamped.toFixed(1).padStart(5, "0");
}

export const CloneView: FC<CloneViewProps> = ({
  chassisTheme,
  autoTranscribe,
  canClone,
  sttReady,
  offline,
  engineName,
  onVoiceSaved,
  onPlayTrack,
  registerShortcuts,
}) => {
  const transcriptId = useId();
  const voiceNameId = useId();

  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [sourceName, setSourceName] = useState<string>("");
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);
  const [playheadSec, setPlayheadSec] = useState<number | null>(null);

  const [recording, setRecording] = useState(false);
  const [recElapsed, setRecElapsed] = useState(0);
  const [vuLevel, setVuLevel] = useState(0);
  const recorderRef = useRef<ActiveMicRecorder | null>(null);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [transcript, setTranscript] = useState("");
  const [voiceName, setVoiceName] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Bumped when the source or trim changes; older transcripts and loads are dropped.
  const sliceRevRef = useRef(0);
  const transcribeReqRef = useRef(0);
  const loadReqRef = useRef(0);
  const micStartingRef = useRef(false);
  const mountedRef = useRef(true);

  const invalidateSlice = useCallback(() => {
    sliceRevRef.current++;
    transcribeReqRef.current++;
    setTranscribing(false);
    setTranscript("");
  }, []);

  const buildTrimmedWav = useCallback((): Blob | null => {
    if (!audioBuffer) return null;
    const { samples, sampleRate } = sliceAudioBufferToMono(
      audioBuffer,
      startSec,
      endSec,
    );
    if (samples.length === 0) return null;
    return encodeMonoWav(samples, sampleRate);
  }, [audioBuffer, startSec, endSec]);

  const runTranscribe = useCallback(
    async (wavBlob: Blob) => {
      if (!sttReady || offline) return;
      const rev = sliceRevRef.current;
      const req = ++transcribeReqRef.current;
      setError(null);
      setTranscribing(true);
      const res = await studioClient.transcribe(wavBlob);
      if (req !== transcribeReqRef.current || rev !== sliceRevRef.current) {
        return;
      }
      setTranscribing(false);
      if (isErr(res)) {
        setError(res.error.message);
        return;
      }
      setTranscript(res.value.trim());
    },
    [sttReady, offline],
  );

  const loadBlob = useCallback(
    async (blob: Blob, label: string) => {
      setError(null);
      setSavedNotice(null);
      const req = ++loadReqRef.current;
      const decoded = await decodeAudioBlob(blob);
      if (req !== loadReqRef.current) return;
      if (isErr(decoded)) {
        setError(`Could not decode audio: ${decoded.error.message}`);
        return;
      }
      const buf = decoded.value;
      const { samples } = sliceAudioBufferToMono(buf, 0, buf.duration);
      invalidateSlice();
      setAudioBuffer(buf);
      setPeaks(computeWaveformPeaks(samples, WAVEFORM_BUCKETS));
      setSourceName(label);
      setStartSec(0);
      const initialEnd = Math.min(buf.duration, 10);
      setEndSec(initialEnd);
      setPlayheadSec(null);
      if (!voiceName.trim()) {
        const clean = label.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
        setVoiceName(clean.slice(0, 32));
      }
      if (autoTranscribe && sttReady && !offline) {
        const sliced = sliceAudioBufferToMono(buf, 0, initialEnd);
        await runTranscribe(encodeMonoWav(sliced.samples, sliced.sampleRate));
      }
    },
    [
      autoTranscribe,
      invalidateSlice,
      offline,
      runTranscribe,
      sttReady,
      voiceName,
    ],
  );

  const stopRecordingTimer = useCallback(() => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
  }, []);

  const handleToggleRecord = useCallback(async () => {
    if (recording && recorderRef.current) {
      stopRecordingTimer();
      const active = recorderRef.current;
      recorderRef.current = null;
      setRecording(false);
      const stopped = await active.stop();
      if (isErr(stopped)) {
        setError(stopped.error.message);
        return;
      }
      await loadBlob(stopped.value, "Mic Recording");
      return;
    }
    if (micStartingRef.current || recorderRef.current) return;
    setError(null);
    setSavedNotice(null);
    micStartingRef.current = true;
    const started = await startMicRecorder(setVuLevel);
    micStartingRef.current = false;
    if (isErr(started)) {
      if (mountedRef.current) setError(started.error.message);
      return;
    }
    if (!mountedRef.current) {
      started.value.cancel();
      return;
    }
    recorderRef.current = started.value;
    setRecording(true);
    setRecElapsed(0);
    const startedAt = Date.now();
    recTimerRef.current = setInterval(() => {
      setRecElapsed((Date.now() - startedAt) / 1000);
    }, 100);
  }, [loadBlob, recording, stopRecordingTimer]);

  const handleCancelRecord = useCallback(() => {
    if (!recording || !recorderRef.current) return;
    stopRecordingTimer();
    recorderRef.current.cancel();
    recorderRef.current = null;
    setRecording(false);
    setRecElapsed(0);
  }, [recording, stopRecordingTimer]);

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

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void loadBlob(file, file.name);
  };

  const handlePreviewSlice = () => {
    const wav = buildTrimmedWav();
    if (!wav) return;
    onPlayTrack({
      id: `clone-preview-${Date.now()}`,
      label: `${sourceName || "Clip"} (${formatTimecode(startSec)}–${formatTimecode(endSec)})`,
      badge: "TRIM",
      url: URL.createObjectURL(wav),
      ephemeral: true,
      filename: "trimmed-reference.wav",
    });
  };

  const handleManualTranscribe = () => {
    const wav = buildTrimmedWav();
    if (wav) void runTranscribe(wav);
  };

  const handleSaveVoice = useCallback(async () => {
    if (!canClone || offline || saving) return;
    const wav = buildTrimmedWav();
    if (!wav) {
      setError("Record or upload an audio reference first.");
      return;
    }
    const trimmedName = voiceName.trim();
    if (!trimmedName) {
      setError("Enter a name for this voice.");
      return;
    }
    setError(null);
    setSaving(true);
    const res = await studioClient.addVoice({
      name: trimmedName,
      audio: wav,
      transcript: transcript.trim() || undefined,
    });
    setSaving(false);
    if (isErr(res)) {
      setError(res.error.message);
      return;
    }
    setSavedNotice(`Saved "${trimmedName}" (${res.value.voice_id})`);
    onVoiceSaved(res.value.voice_id, trimmedName);
  }, [
    buildTrimmedWav,
    canClone,
    offline,
    onVoiceSaved,
    saving,
    transcript,
    voiceName,
  ]);

  useEffect(() => {
    registerShortcuts({
      toggleRecord: () => void handleToggleRecord(),
      cancelRecord: handleCancelRecord,
      primaryAction: () => void handleSaveVoice(),
    });
  }, [
    handleCancelRecord,
    handleSaveVoice,
    handleToggleRecord,
    registerShortcuts,
  ]);

  const vuBars = 16;
  const litBars = Math.round(vuLevel * vuBars);
  const isPeaking = recording && litBars >= 14;

  return (
    <div className="flex flex-col gap-3.5">
      {!offline && !canClone && (
        <GuardrailBanner $tone="amber">
          <WarningIcon className="mt-0.5 shrink-0" size={16} weight="bold" />
          <div>
            Active engine <strong>{engineName}</strong> does not support voice
            cloning. You can still record, trim, and transcribe clips here, or
            switch to a cloning engine (<strong>qwen3-tts</strong>,{" "}
            <strong>pocket</strong>, <strong>ming</strong>,{" "}
            <strong>breeze</strong>) to save voices.
          </div>
        </GuardrailBanner>
      )}

      {/* Step 01: Acquire */}
      <DeckPanel>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BoxedSubLabel>01</BoxedSubLabel>
            <SilkscreenLabel>ACQUIRE REFERENCE AUDIO</SilkscreenLabel>
          </div>
          {sourceName ? (
            <span className="font-mono text-[10.5px] text-zinc-400">
              SRC: <strong className="text-emerald-300">{sourceName}</strong>
            </span>
          ) : (
            <span className="font-mono text-[10px] text-zinc-500">
              5–10S CLEAN SPEECH RECOMMENDED
            </span>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {/* Mic Recorder Pad */}
          <OledScreen className="flex flex-col justify-between gap-3 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <LedLens color={recording ? "red" : "off"} />
                <span className="text-[10px] font-semibold tracking-[0.11em] text-zinc-300 uppercase">
                  {recording ? "REC LIVE" : "MIC INPUT"}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1">
                  <span className="font-sans text-[8px] font-semibold tracking-[0.1em] text-zinc-500 uppercase">
                    PEAK
                  </span>
                  <LedLens color={isPeaking ? "red" : "off"} />
                </div>
                <SevenSegmentDisplay
                  ariaLabel={`Recording elapsed: ${recElapsed.toFixed(1)} seconds`}
                  chassisTheme={chassisTheme}
                  size="sm"
                  tone={recording ? "red" : "lime"}
                  value={formatSevenSegSec(recElapsed)}
                />
              </div>
            </div>

            {/* Segmented Hardware VU Meter */}
            <div className="flex flex-col gap-1">
              <div
                aria-label="Microphone level meter"
                className="grid grid-cols-16 gap-1 rounded-[2px] border border-zinc-900 bg-[#040507] p-1"
              >
                {Array.from({ length: vuBars }, (_, idx) => {
                  const active = recording && idx < litBars;
                  const color =
                    idx >= 13
                      ? active
                        ? "bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.85)]"
                        : "bg-rose-950/45"
                      : idx >= 10
                        ? active
                          ? "bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.75)]"
                          : "bg-amber-950/45"
                        : active
                          ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]"
                          : "bg-emerald-950/35";
                  return (
                    <span
                      className={`h-3 rounded-[1px] transition-colors duration-75 ${color}`}
                      key={idx}
                    />
                  );
                })}
              </div>
              <div
                aria-hidden="true"
                className="flex justify-between px-0.5 font-mono text-[8px] text-zinc-600"
              >
                <span>-36</span>
                <span>-24</span>
                <span>-12</span>
                <span>-6</span>
                <span className="text-rose-500/70">0dB</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <HardwareButton
                $glow={recording ? "red" : "off"}
                $size="sm"
                className="flex-1"
                onClick={() => void handleToggleRecord()}
                type="button"
              >
                {recording ? (
                  <>
                    <StopIcon size={13} weight="fill" /> STOP REC [R]
                  </>
                ) : (
                  <>
                    <MicrophoneIcon size={13} weight="fill" /> RECORD MIC [R]
                  </>
                )}
              </HardwareButton>
              {recording && (
                <HardwareButton
                  $glow="dark"
                  $size="sm"
                  onClick={handleCancelRecord}
                  type="button"
                >
                  CANCEL
                </HardwareButton>
              )}
            </div>
          </OledScreen>

          {/* Dropzone / Sample Loading Bay */}
          <label
            className={`group relative flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-[4px] border border-dashed p-4 text-center font-mono transition-all has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-emerald-400 ${
              dragOver
                ? "border-emerald-400 bg-emerald-950/25 text-emerald-200 shadow-[inset_0_0_24px_rgba(52,211,153,0.12)] group-data-[chassis=kpv]/chassis:border-sky-500 group-data-[chassis=kpv]/chassis:bg-sky-50 group-data-[chassis=kpv]/chassis:text-sky-900"
                : "border-zinc-700/80 bg-[#0b0d10] text-zinc-400 shadow-[inset_0_2px_10px_rgba(0,0,0,0.85)] hover:border-zinc-500 hover:bg-[#0e1116] hover:text-zinc-200 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-white/80 group-data-[chassis=kpv]/chassis:text-zinc-600 group-data-[chassis=kpv]/chassis:shadow-[inset_0_1px_4px_rgba(15,23,42,0.06)] group-data-[chassis=kpv]/chassis:hover:border-sky-400 group-data-[chassis=kpv]/chassis:hover:bg-white group-data-[chassis=kpv]/chassis:hover:text-zinc-900"
            }`}
            onDragLeave={() => setDragOver(false)}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDrop={handleDrop}
          >
            <div className="flex size-9 items-center justify-center rounded-[4px] border border-zinc-800 bg-[#14171c] text-zinc-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors group-hover:border-zinc-600 group-hover:text-emerald-300 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-zinc-100 group-data-[chassis=kpv]/chassis:text-zinc-700 group-data-[chassis=kpv]/chassis:shadow-none group-data-[chassis=kpv]/chassis:group-hover:border-sky-400 group-data-[chassis=kpv]/chassis:group-hover:text-sky-600">
              <UploadSimpleIcon size={18} weight="bold" />
            </div>
            <div className="text-xs font-semibold tracking-[0.04em] text-zinc-200 group-data-[chassis=kpv]/chassis:text-zinc-800">
              DROP AUDIO FILE OR CLICK TO BROWSE
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1">
              {ACCEPTED_FORMATS.map((fmt) => (
                <span
                  className="rounded-[2px] border border-zinc-800 bg-zinc-950/80 px-1.5 py-0.5 text-[9px] text-zinc-500 group-data-[chassis=kpv]/chassis:border-zinc-300 group-data-[chassis=kpv]/chassis:bg-zinc-100 group-data-[chassis=kpv]/chassis:text-zinc-600"
                  key={fmt}
                >
                  {fmt}
                </span>
              ))}
            </div>
            <input
              accept="audio/*"
              aria-label="Upload audio reference file"
              className="sr-only"
              onChange={handleFileChange}
              type="file"
            />
          </label>
        </div>
      </DeckPanel>

      {/* Step 02: Waveform Trim (Always visible — oscilloscope standby when empty) */}
      <DeckPanel>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BoxedSubLabel>02</BoxedSubLabel>
            <SilkscreenLabel>TRIM &amp; AUDITION SLICE</SilkscreenLabel>
          </div>
          <HardwareButton
            $glow={audioBuffer ? "green" : "dark"}
            $size="xs"
            disabled={!audioBuffer}
            onClick={handlePreviewSlice}
            type="button"
          >
            <PlayIcon size={11} weight="fill" />
            PREVIEW SLICE
          </HardwareButton>
        </div>

        {audioBuffer ? (
          <Waveform
            duration={audioBuffer.duration}
            endSec={endSec}
            onChangeTrim={(s, e) => {
              if (s === startSec && e === endSec) return;
              invalidateSlice();
              setStartSec(s);
              setEndSec(e);
            }}
            onSeek={setPlayheadSec}
            peaks={peaks}
            playheadSec={playheadSec}
            startSec={startSec}
          />
        ) : (
          <OledScreen className="oled-scanlines relative flex h-28 w-full flex-col items-center justify-center gap-1.5 px-4 text-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-20"
              style={{
                backgroundImage:
                  "linear-gradient(to right, rgba(148,163,184,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.2) 1px, transparent 1px)",
                backgroundSize: "32px 28px",
              }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-emerald-500/20"
            />
            <span className="relative z-10 rounded-[2px] border border-zinc-800 bg-[#06080a]/90 px-2.5 py-1 text-[10px] font-semibold tracking-[0.12em] text-zinc-500 uppercase">
              OSCILLOSCOPE STANDBY · NO SIGNAL
            </span>
            <span className="relative z-10 text-[10.5px] text-zinc-600">
              Record a mic clip or drop an audio file in deck 01 to inspect
              &amp; trim the waveform
            </span>
          </OledScreen>
        )}
      </DeckPanel>

      {/* Step 03: Transcript + Save */}
      <DeckPanel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2" htmlFor={transcriptId}>
            <BoxedSubLabel>03</BoxedSubLabel>
            <SilkscreenLabel>TRANSCRIPT &amp; SAVE TO BANK</SilkscreenLabel>
          </label>
          <HardwareButton
            $glow="dark"
            $size="xs"
            disabled={!audioBuffer || !sttReady || offline || transcribing}
            onClick={handleManualTranscribe}
            title={
              !sttReady
                ? "STT engine unavailable — type transcript manually"
                : "Transcribe trimmed slice with Whisper/Parakeet"
            }
            type="button"
          >
            <TextAaIcon size={12} weight="bold" />
            {transcribing ? "TRANSCRIBING…" : "TRANSCRIBE SLICE"}
          </HardwareButton>
        </div>

        <StudioTextarea
          id={transcriptId}
          onChange={(e) => setTranscript(e.target.value)}
          placeholder={
            sttReady
              ? "Auto-transcribed from your trimmed clip — edit any misheard words before saving…"
              : "STT is unavailable — enter the exact spoken transcript of your reference clip…"
          }
          rows={3}
          value={transcript}
        />

        <div className="flex flex-wrap items-end gap-3 pt-1">
          <div className="flex min-w-[200px] flex-1 flex-col gap-1.5">
            <label htmlFor={voiceNameId}>
              <SilkscreenLabel>VOICE NAME</SilkscreenLabel>
            </label>
            <StudioInput
              id={voiceNameId}
              onChange={(e) => setVoiceName(e.target.value)}
              placeholder="e.g. Alan Studio Mic"
              value={voiceName}
            />
          </div>

          <HardwareButton
            $glow="green"
            $size="md"
            disabled={
              !audioBuffer ||
              !voiceName.trim() ||
              !canClone ||
              offline ||
              saving
            }
            onClick={() => void handleSaveVoice()}
            type="button"
          >
            <FloppyDiskIcon size={15} weight="bold" />
            {saving ? "SAVING…" : "SAVE VOICE [⌘⏎]"}
          </HardwareButton>
        </div>

        {savedNotice && (
          <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
            <CheckCircleIcon size={15} weight="fill" />
            <span>{savedNotice}</span>
          </div>
        )}
        {error && <p className="font-mono text-xs text-rose-400">{error}</p>}
      </DeckPanel>
    </div>
  );
};
