import { describe, expect, it } from "bun:test";

import { chunkStamp, readyChunks } from "./scribe.js";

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
