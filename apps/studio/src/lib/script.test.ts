import { describe, expect, it } from "bun:test";
import { errAsync, isErr, okAsync, unwrapOk } from "@onrails/result";
import { WAV_HEADER_BYTES } from "./audio.js";
import {
  joinParagraphs,
  paragraphsOf,
  type Spoken,
  speakScript,
  spokenIn,
} from "./script.js";

/** Fake audio: the text itself, padded to whole samples. */
const pcm = (text: string) =>
  new TextEncoder().encode(text.padEnd(text.length + (text.length % 2)))
    .buffer as ArrayBuffer;
const spoken = (...texts: string[]): Spoken =>
  new Map(texts.map((t) => [t, new Blob([pcm(t)])]));
const heard = async (from: Spoken) =>
  Object.fromEntries(
    await Promise.all(
      [...from].map(async ([text, blob]) => [text, await blob.text()] as const),
    ),
  );
const take = (script: string, voice = "") => {
  const paragraphs = paragraphsOf(script);
  const audio = new Map(
    paragraphs.map((p) => [p, new Blob([pcm(voice + p)])] as const),
  );
  return { text: script, ...joinParagraphs(paragraphs, audio) };
};

it("divides a script at blank lines", () => {
  expect(paragraphsOf("One.\nStill one.\n \n\nTwo.\n\n")).toEqual([
    "One.\nStill one.",
    "Two.",
  ]);
  expect(paragraphsOf("  \n\n ")).toEqual([]);
});

it("joins paragraphs into one WAV with a pause between them", async () => {
  const { blob, parts } = take("ab\n\ncd");
  const pause = 0.95 * 24_000 * 2;
  expect(parts).toEqual([
    { text: "ab", start: WAV_HEADER_BYTES, end: WAV_HEADER_BYTES + 2 },
    {
      text: "cd",
      start: WAV_HEADER_BYTES + 2 + pause,
      end: WAV_HEADER_BYTES + 4 + pause,
    },
  ]);
  const wav = new DataView(await blob.arrayBuffer());
  expect(wav.byteLength).toBe(WAV_HEADER_BYTES + 4 + pause);
  expect(wav.getUint32(40, true)).toBe(4 + pause);
  expect(wav.getUint32(24, true)).toBe(24_000);
});

describe("spokenIn", () => {
  it("finds the newest reading of each paragraph", async () => {
    const takes = [take("ab\n\nnew!", "2"), take("ab\n\nold!", "1")];
    expect(await heard(spokenIn("ab\n\nmore", takes))).toEqual({
      ab: "2ab ",
      "new!": "2new! ",
      "old!": "1old! ",
    });
  });

  it("finds nothing when the newest take has the same script", () => {
    expect(spokenIn("ab\n\ncd", [take("ab\n\ncd"), take("ab")]).size).toBe(0);
  });

  it("goes on with a script that failed, but reads a finished one afresh", () => {
    const failed = (script: string) => ({ script, spoken: spoken("ab", "cd") });
    const found = (script: string, last: string, unfinished: string) => [
      ...spokenIn(script, [take(last)], failed(unfinished)).keys(),
    ];
    expect(found("ab\n\ncd\n\nef", "ab", "ab\n\ncd\n\nef")).toEqual([
      "ab",
      "cd",
    ]);
    // Edited after the failure.
    expect(found("ab\n\ncd\n\ngh", "ab", "ab\n\ncd\n\nef")).toEqual([
      "ab",
      "cd",
    ]);
    // Back to the script of the newest take.
    expect(found("ab", "ab", "ab\n\ncd\n\nef")).toEqual([]);
    // The second reading of a script is the one that failed.
    expect(found("ab\n\ncd", "ab\n\ncd", "ab\n\ncd")).toEqual(["ab", "cd"]);
  });
});

describe("speakScript", () => {
  it("asks only for the paragraphs that are not spoken yet, each once", async () => {
    const asked: string[] = [];
    const result = unwrapOk(
      await speakScript(
        ["ab", "cd", "ef", "cd"],
        spoken("ab"),
        (p) => {
          asked.push(p);
          return okAsync(pcm(p));
        },
        () => {},
      ),
    );
    expect(asked).toEqual(["cd", "ef"]);
    const audio = result.parts.map(({ start, end }) =>
      result.blob.slice(start, end).text(),
    );
    expect(await Promise.all(audio)).toEqual(["ab", "cd", "ef", "cd"]);
  });

  it("stops at a failure and hands over what was spoken before it", async () => {
    const asked: string[] = [];
    let kept: Spoken = new Map();
    const result = await speakScript(
      ["ab", "cd", "ef"],
      new Map(),
      (p) => {
        asked.push(p);
        return p === "cd" ? errAsync("busy") : okAsync(pcm(p));
      },
      (all) => {
        kept = all;
      },
    );
    expect(isErr(result) && result.error).toBe("busy");
    expect(asked).toEqual(["ab", "cd"]);
    expect([...kept.keys()]).toEqual(["ab"]);
  });
});
