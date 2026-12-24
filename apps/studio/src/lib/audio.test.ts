import { describe, expect, it } from "bun:test";
import {
  computeWaveformPeaks,
  encodeMonoWav,
  fitPeaks,
  formatTimecode,
  levelAt,
  mouthAt,
} from "./audio.js";

describe("studio audio utilities", () => {
  it("formats timecodes as MM:SS.d", () => {
    expect(formatTimecode(0)).toBe("00:00.0");
    expect(formatTimecode(2.46)).toBe("00:02.4");
    expect(formatTimecode(2.3)).toBe("00:02.3");
    expect(formatTimecode(65.9)).toBe("01:05.9");
    expect(formatTimecode(-3)).toBe("00:00.0");
  });

  it("computes normalized waveform peaks", () => {
    const samples = new Float32Array([0, 0.25, 0.5, 0.25, 0, -0.1, 0, 0]);
    const peaks = computeWaveformPeaks(samples, 4);
    expect(peaks).toHaveLength(4);
    expect(peaks[0]).toBeCloseTo(0.5, 3);
    expect(peaks[1]).toBeCloseTo(1.0, 3);
    expect(peaks[2]).toBeCloseTo(0.2, 3);
    expect(peaks[3]).toBe(0);
  });

  it("fits peaks to any number of bars", () => {
    expect(fitPeaks([0.2, 0.4, 0.1, 0.1], 2)).toEqual(
      [1, 0.1 / 0.3].map((v) => expect.closeTo(v, 5)),
    );
    expect(fitPeaks([0.5, 1], 4)).toEqual([0.5, 0.5, 1, 1]);
    expect(fitPeaks([0, 0], 2)).toEqual([0, 0]);
    expect(fitPeaks([], 3)).toEqual([]);
  });

  it("reads the level around a position", () => {
    // Ten peaks a second, so the window is one or two peaks wide.
    const peaks = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1];
    expect(levelAt(peaks, 0, 1)).toBe(0);
    expect(levelAt(peaks, 0.5, 1)).toBeCloseTo(0.5);
    expect(levelAt(peaks, 1, 1)).toBe(1);
    expect(levelAt([], 0.5, 1)).toBe(0);
    // The sound has just begun: the middle of the mouth opens before the sides.
    const [middle = 0, , side = 0] = mouthAt(peaks, 0.55, 1);
    expect(middle).toBeGreaterThan(side);
    expect(mouthAt(peaks, 0, 1)).toEqual([0, 0, 0]);
    expect(levelAt(peaks, 0.5, 0)).toBe(0);
  });

  it("encodes valid 16-bit mono PCM WAV bytes", async () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const blob = encodeMonoWav(samples, 16_000);
    expect(blob.type).toBe("audio/wav");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const magic = String.fromCharCode(...bytes.slice(0, 4));
    const wave = String.fromCharCode(...bytes.slice(8, 12));
    expect(magic).toBe("RIFF");
    expect(wave).toBe("WAVE");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(16384);
    expect(view.getInt16(48, true)).toBe(-16384);
    expect(view.getInt16(50, true)).toBe(32767);
    expect(view.getInt16(52, true)).toBe(-32768);
  });
});
