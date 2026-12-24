import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";

export type StudioAudioError = TaggedError<"StudioAudioError">;

const toAudioError = tagError("StudioAudioError");

/** Format seconds into a crisp `MM:SS.d` hardware timecode readout. */
export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalTenths = Math.floor(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor(totalTenths / 10) % 60;
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

/** Downsample mono PCM into normalized `[0, 1]` peak buckets for waveform rendering. */
export function computeWaveformPeaks(
  samples: Float32Array,
  buckets: number,
): number[] {
  if (samples.length === 0 || buckets <= 0) return [];
  const step = samples.length / buckets;
  const raw = new Float32Array(buckets);
  let maxPeak = 0;
  for (let i = 0; i < buckets; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let j = start; j < end && j < samples.length; j++) {
      const v = Math.abs(samples[j] ?? 0);
      if (v > peak) peak = v;
    }
    raw[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }
  const scale = maxPeak > 1e-4 ? 1 / maxPeak : 1;
  return Array.from(raw, (v) => Math.min(1, v * scale));
}

/** Average peaks into `count` bars, and scale the loudest bar to 1. */
export function fitPeaks(peaks: readonly number[], count: number): number[] {
  if (peaks.length === 0 || count <= 0) return [];
  const step = peaks.length / count;
  const bars = Array.from({ length: count }, (_, i) => {
    const start = Math.floor(i * step);
    const part = peaks.slice(
      start,
      Math.max(start + 1, Math.floor((i + 1) * step)),
    );
    return part.reduce((sum, peak) => sum + peak, 0) / part.length;
  });
  const loudest = Math.max(...bars);
  return loudest > 0 ? bars.map((bar) => bar / loudest) : bars;
}

/** How loud the audio is around `progress` (0 to 1), averaged over about 80 ms. */
export function levelAt(
  peaks: readonly number[],
  progress: number,
  duration: number,
) {
  if (peaks.length === 0 || duration <= 0) return 0;
  const reach = (peaks.length * 0.04) / duration;
  const at = progress * peaks.length;
  const start = Math.min(peaks.length - 1, Math.max(0, Math.floor(at - reach)));
  const near = peaks.slice(start, Math.max(start + 1, Math.ceil(at + reach)));
  return near.reduce((sum, peak) => sum + peak, 0) / near.length;
}

/**
 * How open a mouth is, from the middle outwards: the sides follow a moment
 * later. The square root lets quiet speech open it too.
 */
export const mouthAt = (
  peaks: readonly number[],
  progress: number,
  duration: number,
) =>
  [0, 0.045, 0.09].map((delay) =>
    Math.sqrt(levelAt(peaks, progress - delay / duration, duration)),
  );

/** Mix an `AudioBuffer` to mono float32 and slice `[startSec, endSec]`. */
export function sliceAudioBufferToMono(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
): { samples: Float32Array; sampleRate: number } {
  const rate = buffer.sampleRate;
  const startIdx = Math.max(0, Math.floor(startSec * rate));
  const endIdx = Math.min(buffer.length, Math.ceil(endSec * rate));
  const length = Math.max(0, endIdx - startIdx);
  const mono = new Float32Array(length);
  const channels = buffer.numberOfChannels;
  if (length === 0 || channels === 0) {
    return { samples: mono, sampleRate: rate };
  }
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] = (mono[i] ?? 0) + (data[startIdx + i] ?? 0) / channels;
    }
  }
  return { samples: mono, sampleRate: rate };
}

export const WAV_HEADER_BYTES = 44;

/** The header of a WAV with `dataSize` bytes of 16-bit mono PCM. */
export function wavHeader(dataSize: number, sampleRate: number): ArrayBuffer {
  const header = new ArrayBuffer(WAV_HEADER_BYTES);
  const view = new DataView(header);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes a second
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  return header;
}

/** Encode mono float32 PCM samples into a 16-bit PCM WAV Blob. */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): Blob {
  const pcm = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    pcm.setInt16(
      i * 2,
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767),
      true,
    );
  });
  return new Blob([wavHeader(pcm.byteLength, sampleRate), pcm], {
    type: "audio/wav",
  });
}

/** Decode any browser-supported audio Blob into an `AudioBuffer`. */
export const decodeAudioBlob = (
  blob: Blob,
): ResultAsync<AudioBuffer, StudioAudioError> =>
  tryAsync(async () => {
    const ctx = new AudioContext();
    try {
      const raw = await blob.arrayBuffer();
      return await ctx.decodeAudioData(raw.slice(0));
    } finally {
      await ctx.close();
    }
  }, toAudioError);

export interface ActiveMicRecorder {
  /** Settles when the recording ends: by `stop`, by `cancel` or by itself (microphone unplugged). */
  recording: ResultAsync<Blob, StudioAudioError>;
  stop: () => void;
  /** Stop, and free the microphone at once. */
  cancel: () => void;
}

/** Start browser microphone capture with real-time RMS level metering `[0, 1]`. */
export const startMicRecorder = (
  onLevel: (level: number) => void,
): ResultAsync<ActiveMicRecorder, StudioAudioError> =>
  tryAsync(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Microphone capture is unavailable in this browser context.",
      );
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    let rafId = 0;
    let audioCtx: AudioContext | null = null;
    let cleanedUp = false;
    // Runs once: cancel() and the stop listener both call it, and a second close() rejects.
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      cancelAnimationFrame(rafId);
      onLevel(0);
      for (const track of stream.getTracks()) track.stop();
      void audioCtx?.close();
    };

    // Any setup failure after getUserMedia must release what was acquired.
    try {
      const ctx = new AudioContext();
      audioCtx = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      const timeData = new Float32Array(analyser.fftSize);
      const pollLevel = () => {
        analyser.getFloatTimeDomainData(timeData);
        let sum = 0;
        for (let i = 0; i < timeData.length; i++) {
          const s = timeData[i] ?? 0;
          sum += s * s;
        }
        const rms = Math.sqrt(sum / timeData.length);
        onLevel(Math.min(1, rms * 3.5));
        rafId = requestAnimationFrame(pollLevel);
      };
      rafId = requestAnimationFrame(pollLevel);

      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
      ];
      const mimeType = preferredTypes.find((t) =>
        MediaRecorder.isTypeSupported(t),
      );
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.addEventListener("dataavailable", (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      });
      // Listen before start: the recorder can stop on its own (track ended).
      const completion = new Promise<Blob>((resolve, reject) => {
        recorder.addEventListener(
          "stop",
          () => {
            cleanup();
            resolve(
              new Blob(chunks, { type: recorder.mimeType || "audio/webm" }),
            );
          },
          { once: true },
        );
        recorder.addEventListener(
          "error",
          () => {
            cleanup();
            reject(new Error("Recording failed."));
          },
          { once: true },
        );
      });
      // It can reject before anyone waits for it.
      completion.catch(() => {});
      recorder.start(100);

      const stop = () => {
        if (recorder.state !== "inactive") recorder.stop();
      };
      return {
        recording: tryAsync(() => completion, toAudioError),
        stop,
        cancel: () => {
          stop();
          cleanup();
        },
      };
    } catch (err) {
      cleanup();
      throw err;
    }
  }, toAudioError);
