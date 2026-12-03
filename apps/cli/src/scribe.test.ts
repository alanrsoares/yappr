import { describe, expect, it } from "bun:test";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { errAsync, okAsync, type ResultAsync, tryAsync } from "@onrails/result";
import { toError } from "@yappr/lib/result";

import { chunkStamp, readyChunks, scribe } from "./scribe.js";

describe("chunkStamp", () => {
  it.each([
    [0, "[00:00]"],
    [1, "[00:30]"],
    [5, "[02:30]"],
    [120, "[1:00:00]"],
    [121, "[1:00:30]"],
  ])("chunk %i → %s", (index, stamp) => {
    expect(chunkStamp(index)).toBe(stamp);
  });
});

describe("readyChunks", () => {
  const files = [
    "chunk-00001.wav",
    "notes.txt",
    "chunk-00000.wav",
    "chunk-00002.wav",
  ];

  it("holds back the newest chunk while recording", () => {
    expect(readyChunks(files, false)).toEqual([
      "chunk-00000.wav",
      "chunk-00001.wav",
    ]);
  });

  it("releases every chunk once stopped", () => {
    expect(readyChunks(files, true)).toEqual([
      "chunk-00000.wav",
      "chunk-00001.wav",
      "chunk-00002.wav",
    ]);
  });

  it("is empty with no chunks", () => {
    expect(readyChunks([], false)).toEqual([]);
  });
});

/** Fake recorder: writes `n` chunk files, then waits for the stop signal. */
const fakeAudio = (n: number) => ({
  recordSegments: (
    dir: string,
    _device: string | undefined,
    _seconds: number,
    signal: AbortSignal,
  ) =>
    tryAsync(
      async () => {
        for (let i = 0; i < n; i++)
          await writeFile(
            path.join(dir, `chunk-${String(i).padStart(5, "0")}.wav`),
            `${i}`,
          );
        if (!signal.aborted)
          await new Promise((r) =>
            signal.addEventListener("abort", r, { once: true }),
          );
      },
      (e) => ({
        kind: "LocalAudioError" as const,
        message: toError(e).message,
      }),
    ),
});

async function runScribe(
  chunks: number,
  transcribe: (file: string) => ResultAsync<string, { message: string }>,
) {
  const root = await mkdtemp(path.join(tmpdir(), "scribe-test-"));
  const outPath = path.join(root, "notes.md");
  const summaries: string[] = [];
  await scribe({
    audio: fakeAudio(chunks),
    transcribe,
    device: undefined,
    outPath,
    tmpRoot: root,
    pollMs: 1,
    stop: Bun.sleep(20),
    summarize: async (t) => {
      summaries.push(t);
      return "SUMMARY";
    },
  });
  const left = (await readdir(root)).filter((f) =>
    f.startsWith("yappr-scribe-"),
  );
  return { notes: await readFile(outPath, "utf8"), summaries, left };
}

describe("scribe", () => {
  it("transcribes every chunk in order, summarises, and removes the chunks", async () => {
    const r = await runScribe(3, (f) =>
      tryAsync(async () => `said ${await readFile(f, "utf8")}`, toError),
    );
    expect(r.summaries).toEqual([
      "[00:00] said 0\n[00:30] said 1\n[01:00] said 2",
    ]);
    expect(r.notes).toContain("## Summary\n\nSUMMARY");
    expect(r.left).toEqual([]);
  });

  it("keeps the chunks when a transcription fails", async () => {
    const r = await runScribe(2, (f) =>
      f.endsWith("00001.wav")
        ? errAsync({ message: "stt down" })
        : okAsync("hi"),
    );
    expect(r.notes).toContain("[00:00] hi");
    expect(r.left.length).toBe(1);
  });
});
