import { describe, expect, it } from "bun:test";
import { errAsync, okAsync, tryAsync } from "@onrails/result";
import { tagError } from "@yappr/lib/result";
import type { HealthResponse } from "@yappr/sdk/speech";
import type { Take } from "../state/studio.js";
import { captionWords, currentLine, spokenCount, startsOf } from "./caption.js";
import { wavName } from "./clip.js";
import { engineProblem } from "./engine-status.js";
import { gaze } from "./gaze.js";
import { remember } from "./remember.js";
import { shortcutFor } from "./shortcuts.js";
import { takeChanges, takeKeeper } from "./take-store.js";
import { hasTrait, toggleTrait } from "./traits.js";
import { moveEdge } from "./trim.js";
import { voiceColour, voiceEyes } from "./voice-colour.js";

describe("live caption", () => {
  const text = "  Hello there.\nHow are you?  ";
  const words = captionWords(text);

  it("splits into words that join back to the text", () => {
    expect(words.join("")).toBe(text);
    expect(words).toHaveLength(5);
  });

  it("splits a long blank text in linear time", () => {
    const start = performance.now();
    expect(captionWords(" ".repeat(40_000))).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it("lights no word before the start and every word at the end", () => {
    const at = (time: number, of = words) =>
      spokenCount(of, { time, duration: 1 });
    expect(at(0)).toBe(0);
    expect(at(0.01)).toBe(1);
    expect(at(1)).toBe(5);
    expect(at(0.5, [])).toBe(0);
  });

  it("follows the moments when the words were heard", () => {
    const starts = [0, 0.4, 2, 2.2, 2.4];
    const at = (time: number, heard = starts) =>
      spokenCount(words, { starts: heard, time, duration: 3 });
    expect([0, 0.1, 1.9, 2, 3].map((time) => at(time))).toEqual([
      0, 1, 2, 3, 5,
    ]);
    // Timings of another text do not fit; the estimate stays.
    expect(at(1.9, [0])).toBeGreaterThan(2);
  });

  it("takes timings only for the same words", () => {
    const heard = (...of: string[]) =>
      of.map((text, start) => ({ text, start }));
    expect(startsOf(" One.\nTwo. ", heard("One.", "Two."))).toEqual([0, 1]);
    // As many words, divided at other places.
    expect(
      startsOf("One.\x1eTwo.\ufeffThree.", heard("One.", "Two.\ufeffThree.")),
    ).toBeUndefined();
  });

  it("shows only the sentence being spoken", () => {
    const line = currentLine(words, 4);
    expect(line.words.join("").trim()).toBe("How are you?");
    expect(line.spoken).toBe(2);
    expect(currentLine([], 0)).toEqual({ words: [], spoken: 0 });
  });
});

it("gives a voice one stable colour, and no colour to a clip that is not a voice", () => {
  expect(voiceColour("af_sky")).toBe(voiceColour("af_sky"));
  const ids = Array.from({ length: 200 }, (_, i) => `voice_${i}`);
  expect([...new Set(ids.map(voiceColour))].sort()).toEqual([..."01234567"]);
  expect(voiceColour(null)).toBe("none");
  const eyes = ids.map((id) => voiceEyes(id, 4));
  expect(eyes).toEqual(ids.map((id) => voiceEyes(id, 4)));
  expect([...new Set(eyes)].sort()).toEqual([0, 1, 2, 3]);
  expect(voiceEyes(null, 4)).toBe(0);
});

it("turns eyes towards a point, but never out of the face", () => {
  const eyes = { x: 100, y: 100 };
  expect(gaze(eyes, eyes)).toEqual({ x: 0, y: 0 });
  const near = gaze(eyes, { x: 130, y: 100 });
  const far = gaze(eyes, { x: 9000, y: 100 });
  expect(near.x).toBeGreaterThan(0);
  expect(far.x).toBeGreaterThan(near.x);
  expect(far.x).toBeLessThan(2.2);
  expect(gaze(eyes, { x: 100, y: 0 }).y).toBeLessThan(0);
});

describe("shortcuts", () => {
  const press = (key: string, more = {}) =>
    shortcutFor({
      key,
      command: false,
      alt: false,
      typing: false,
      onControl: false,
      ...more,
    });

  it("leaves plain keys to a text field, but not the main action", () => {
    expect(press("r", { typing: true })).toBeNull();
    expect(press("Enter", { typing: true, command: true })).toEqual({
      do: "main",
    });
  });

  it("leaves Space to a focused control and Command keys to the browser", () => {
    expect(press(" ")).toEqual({ do: "play" });
    expect(press(" ", { onControl: true })).toBeNull();
    expect(press("r", { command: true })).toBeNull();
  });
});

describe("engineProblem", () => {
  const base = { locked: false, offline: false, serverUrl: "http://x" };
  const health = { tts: "ready", stt: "ready" } as HealthResponse;

  it("is null when ready and while loading", () => {
    expect(engineProblem({ ...base, health })).toBeNull();
    expect(engineProblem({ ...base, health: null })).toBeNull();
  });

  it("names the real cause", () => {
    const failed = { ...health, tts: "unavailable", tts_error: "no weights" };
    expect(engineProblem({ ...base, health: failed })?.detail).toContain(
      "no weights",
    );
    expect(
      engineProblem({ ...base, health: null, offline: true })?.title,
    ).toContain("http://x");
    // A lost launch secret also makes the server look offline.
    expect(
      engineProblem({ ...base, health: null, offline: true, locked: true })
        ?.title,
    ).toContain("signed in");
  });
});

it("writes only the takes that changed", () => {
  const take = (id: string) => ({ id }) as Take;
  const [a, b, c] = [take("a"), take("b"), take("c")];
  const timed = { ...b, starts: [0] };
  expect(takeChanges([a, b], [c, timed])).toEqual({
    put: [c, timed],
    remove: ["a"],
  });
  expect(takeChanges([a, b], [a, b])).toEqual({ put: [], remove: [] });
});

describe("takeKeeper", () => {
  const take = (id: string) => ({ id }) as Take;
  const [a, b] = [take("a"), take("b")];
  type Changes = ReturnType<typeof takeChanges>;

  it("deletes a take that was removed while it was being saved", async () => {
    const writes: Changes[] = [];
    const gate = Promise.withResolvers<void>();
    const keeper = takeKeeper(
      () => {},
      (changes) => {
        writes.push(changes);
        return tryAsync(() => gate.promise, tagError("TakeStoreError"));
      },
    );
    keeper.loaded([]);
    const saving = keeper.changed([a]);
    await keeper.changed([]);
    expect(writes).toEqual([{ put: [a], remove: [] }]);
    gate.resolve();
    await saving;
    expect(writes.slice(1)).toEqual([{ put: [], remove: ["a"] }]);
  });

  it("writes nothing before the saved takes are known, and retries a failure", async () => {
    const writes: Changes[] = [];
    const reports: (string | null)[] = [];
    const keeper = takeKeeper(
      (error) => reports.push(error),
      (changes) => {
        writes.push(changes);
        return writes.length === 1
          ? errAsync(tagError("TakeStoreError")("disk full"))
          : okAsync(undefined);
      },
    );
    await keeper.changed([a]);
    expect(writes).toEqual([]);
    keeper.loaded([]);
    await keeper.changed([a]);
    await keeper.changed([b, a]);
    expect(writes).toEqual([
      { put: [a], remove: [] },
      { put: [b, a], remove: [] },
    ]);
    expect(reports).toEqual(["disk full", null]);
  });
});

it("says why the browser refused to remember a value", () => {
  const { localStorage } = globalThis;
  const refuse = () => {
    throw new Error("quota exceeded");
  };
  try {
    Object.assign(globalThis, { localStorage: { setItem: refuse } });
    expect(remember("key", "value")).toBe("quota exceeded");
    Object.assign(globalThis, { localStorage: { setItem: () => {} } });
    expect(remember("key", "value")).toBeNull();
  } finally {
    Object.assign(globalThis, { localStorage });
  }
});

it("toggles a trait without touching the rest of the description", () => {
  const added = toggleTrait("calm, clear", "slightly raspy");
  expect(added).toBe("calm, clear, slightly raspy");
  expect(hasTrait(added, "Slightly Raspy")).toBe(true);
  expect(toggleTrait(added, "slightly raspy")).toBe("calm, clear");
  expect(toggleTrait("", "slightly raspy")).toBe("slightly raspy");
});

it("keeps a trim inside the clip and at least half a second long", () => {
  const trim = { start: 1, end: 4, duration: 5 };
  expect(moveEdge("start", 9, trim)).toEqual({ start: 3.5, end: 4 });
  expect(moveEdge("start", -1, trim)).toEqual({ start: 0, end: 4 });
  expect(moveEdge("end", 0, trim)).toEqual({ start: 1, end: 1.5 });
  expect(moveEdge("end", 9, trim)).toEqual({ start: 1, end: 5 });
});

it("does not round a trim past its limits", () => {
  const trim = { start: 0, end: 1.006, duration: 1.006 };
  const { start } = moveEdge("start", 9, trim);
  expect(trim.end - start).toBeCloseTo(0.5, 6);
  expect(moveEdge("end", 9, trim).end).toBe(1.006);
  const short = { start: 0, end: 0.304, duration: 0.304 };
  expect(moveEdge("start", 9, short)).toEqual({ start: 0, end: 0.304 });
  expect(moveEdge("end", 0, short)).toEqual({ start: 0, end: 0.304 });
});

it("makes a file name from any voice name", () => {
  expect(wavName("Zoë / Night", "take", 2)).toBe("zoë-night-take-2.wav");
  expect(wavName("!!")).toBe("clip.wav");
});
