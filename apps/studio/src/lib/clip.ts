import { isErr } from "@onrails/result";
import {
  computeWaveformPeaks,
  decodeAudioBlob,
  sliceAudioBufferToMono,
} from "./audio.js";

/** Finer than the widest waveform: `Bars` averages it down to the bars that fit. */
export const CLIP_BUCKETS = 2000;

/** Duration and waveform of rendered audio; empty when the browser cannot decode it. */
export async function measureClip(blob: Blob) {
  const decoded = await decodeAudioBlob(blob);
  if (isErr(decoded)) return { duration: 0, peaks: [] };
  const buffer = decoded.value;
  const { samples } = sliceAudioBufferToMono(buffer, 0, buffer.duration);
  return {
    duration: buffer.duration,
    peaks: computeWaveformPeaks(samples, CLIP_BUCKETS),
  };
}

/** A safe `.wav` file name from a voice name or label. */
export const wavName = (...parts: (string | number)[]) =>
  `${
    parts
      .join("-")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "") || "clip"
  }.wav`;
