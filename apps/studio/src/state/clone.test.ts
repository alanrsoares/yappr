import { describe, expect, it } from "bun:test";
import { errAsync, okAsync, ResultAsync } from "@onrails/result";
import type { ActiveMicRecorder, StudioAudioError } from "../lib/audio.js";
import { createCloneSession } from "./clone.js";

const buffer = (duration: number, sampleRate = 100) =>
  ({
    duration,
    sampleRate,
    length: duration * sampleRate,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(duration * sampleRate).fill(0.5),
  }) as unknown as AudioBuffer;

const audioError = (message: string): StudioAudioError => ({
  kind: "StudioAudioError",
  message,
});

/** A step whose end the test decides. */
const pending = <T>() => {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { result: ResultAsync.fromSafePromise(promise), resolve };
};

const settle = () => Bun.sleep(0);

type Options = Parameters<typeof createCloneSession>[0];

function setup(options: Partial<Options> = {}) {
  const engine = { clones: true, transcribes: true };
  const saved: string[] = [];
  const session = createCloneSession({
    engine: () => engine,
    onSaved: (id) => saved.push(id),
    startMic: () => errAsync(audioError("no microphone")),
    decode: () => okAsync(buffer(42)),
    transcribeClip: () => okAsync({ text: " heard words " }),
    saveClip: () => okAsync({ voice_id: "v1", requires_verification: false }),
    ...options,
  });
  const type = (name: "voiceName" | "transcript", value: string) =>
    session.form.actions.setField({ name, value });
  const values = () => session.form.get("values");
  return { session, engine, saved, type, values };
}

/** A microphone whose recording ends when `stop` runs, or when the test unplugs it. */
function fakeMic() {
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  const log: string[] = [];
  const recorder: ActiveMicRecorder = {
    recording: ResultAsync.fromPromise(promise, () => audioError("mic broke")),
    stop: () => {
      log.push("stop");
      resolve(new Blob());
    },
    cancel: () => {
      log.push("cancel");
      resolve(new Blob());
    },
  };
  return { recorder, log, unplug: () => resolve(new Blob()), breaks: reject };
}

describe("clone session: a reference", () => {
  it("opens a file: at most 10 s selected, named after it, transcribed", async () => {
    const { session, values } = setup();
    await session.open(new Blob(), "nora_take-2.wav");
    expect(session.state.get("endSec")).toBe(10);
    expect(values()).toEqual({
      voiceName: "nora take 2",
      transcript: "heard words",
    });
  });

  it("keeps a name that is already there", async () => {
    const { session, type, values } = setup();
    type("voiceName", "Nora");
    await session.open(new Blob(), "a.wav");
    expect(values().voiceName).toBe("Nora");
  });

  it("keeps the last file when an earlier one decodes late", async () => {
    const slow = pending<AudioBuffer>();
    const decoded = [slow.result, okAsync(buffer(3))];
    const { session } = setup({
      decode: () => decoded.shift() ?? okAsync(buffer(1)),
    });
    const first = session.open(new Blob(), "first.wav");
    await session.open(new Blob(), "second.wav");
    slow.resolve(buffer(9));
    await first;
    expect(session.state.get("sourceName")).toBe("second.wav");
  });

  it("reports a file that does not decode and keeps the old reference", async () => {
    const decoded = [okAsync(buffer(3)), errAsync(audioError("not audio"))];
    const { session } = setup({
      decode: () => decoded.shift() ?? okAsync(buffer(1)),
    });
    await session.open(new Blob(), "good.wav");
    await session.open(new Blob(), "bad.txt");
    expect(session.state.get("error")).toContain("not audio");
    expect(session.state.get("sourceName")).toBe("good.wav");
  });
});

describe("clone session: its words", () => {
  it("keeps words typed while the clip is transcribed", async () => {
    const slow = pending<{ text: string }>();
    const { session, type, values } = setup({
      transcribeClip: () => slow.result,
    });
    const opened = session.open(new Blob(), "a.wav");
    await settle();
    expect(session.state.get("transcribing")).toBe(true);
    type("transcript", "typed words");
    slow.resolve({ text: "heard words" });
    await opened;
    expect(values().transcript).toBe("typed words");
    expect(session.state.get("transcribing")).toBe(false);
  });

  it("replaces words that were there before, on request", async () => {
    const { session, type, values } = setup();
    session.state.actions.autoTranscribeSet(false);
    await session.open(new Blob(), "a.wav");
    expect(values().transcript).toBe("");
    type("transcript", "old words");
    await session.transcribe();
    expect(values().transcript).toBe("heard words");
  });

  it("voids the words on a new trim, also when they arrive after it", async () => {
    const slow = pending<{ text: string }>();
    const { session, values } = setup({ transcribeClip: () => slow.result });
    const opened = session.open(new Blob(), "a.wav");
    await settle();
    session.trim(1, 5);
    slow.resolve({ text: "words of the old clip" });
    await opened;
    expect(values().transcript).toBe("");
    expect(session.state.get("transcribing")).toBe(false);
  });

  it("keeps the words when a trim changes nothing", async () => {
    const { session, values } = setup();
    await session.open(new Blob(), "a.wav");
    session.trim(0, 10);
    expect(values().transcript).toBe("heard words");
  });

  it("does not ask an engine that cannot transcribe", async () => {
    let asked = 0;
    const { session, engine } = setup({
      transcribeClip: () => {
        asked++;
        return okAsync({ text: "" });
      },
    });
    engine.transcribes = false;
    await session.open(new Blob(), "a.wav");
    expect(asked).toBe(0);
  });
});

describe("clone session: a recording", () => {
  it("opens what was recorded when it stops", async () => {
    const mic = fakeMic();
    const { session, values } = setup({
      startMic: () => okAsync(mic.recorder),
    });
    session.toggleRecord();
    // A second press while the microphone starts does nothing.
    session.toggleRecord();
    await settle();
    expect(session.state.get("recording")).toBe(true);
    session.toggleRecord();
    await settle();
    expect(mic.log).toEqual(["stop"]);
    expect(session.state.get("recording")).toBe(false);
    expect(session.state.get("sourceName")).toBe("Mic Recording");
    expect(values().transcript).toBe("heard words");
  });

  it("notices that the microphone went away, and keeps what it heard", async () => {
    const mic = fakeMic();
    const { session } = setup({ startMic: () => okAsync(mic.recorder) });
    session.toggleRecord();
    await settle();
    mic.unplug();
    await settle();
    expect(session.state.get("recording")).toBe(false);
    expect(session.state.get("sourceName")).toBe("Mic Recording");
  });

  it("keeps a file opened during the recording when the microphone goes away", async () => {
    const mic = fakeMic();
    const { session } = setup({ startMic: () => okAsync(mic.recorder) });
    session.toggleRecord();
    await settle();
    await session.open(new Blob(), "newer.wav");
    mic.unplug();
    await settle();
    expect(session.state.get("recording")).toBe(false);
    expect(session.state.get("sourceName")).toBe("newer.wav");
  });

  it("opens the recording over that file when the user stops it", async () => {
    const mic = fakeMic();
    const { session } = setup({ startMic: () => okAsync(mic.recorder) });
    session.toggleRecord();
    await settle();
    await session.open(new Blob(), "newer.wav");
    session.toggleRecord();
    await settle();
    expect(session.state.get("sourceName")).toBe("Mic Recording");
  });

  it("ends, with the reason, when the recorder breaks", async () => {
    const mic = fakeMic();
    const { session } = setup({ startMic: () => okAsync(mic.recorder) });
    session.toggleRecord();
    await settle();
    mic.breaks(new Error());
    await settle();
    expect(session.state.get("recording")).toBe(false);
    expect(session.state.get("error")).toBe("mic broke");
  });

  it("throws a cancelled recording away", async () => {
    const mic = fakeMic();
    const { session } = setup({ startMic: () => okAsync(mic.recorder) });
    session.toggleRecord();
    await settle();
    session.cancelRecord();
    await settle();
    expect(mic.log).toEqual(["cancel"]);
    expect(session.state.get("recording")).toBe(false);
    expect(session.state.get("audioBuffer")).toBeNull();
  });

  it("frees a microphone that starts after the cancel, and can record again", async () => {
    const mic = fakeMic();
    const slow = pending<ActiveMicRecorder>();
    const started = [slow.result, okAsync(fakeMic().recorder)];
    const { session } = setup({
      startMic: () => started.shift() ?? errAsync(audioError("no more")),
    });
    session.toggleRecord();
    session.cancelRecord();
    slow.resolve(mic.recorder);
    await settle();
    expect(mic.log).toEqual(["cancel"]);
    expect(session.state.get("recording")).toBe(false);
    session.toggleRecord();
    await settle();
    expect(session.state.get("recording")).toBe(true);
    session.cancelRecord();
  });

  it("reports a microphone that does not start", async () => {
    const { session } = setup();
    session.toggleRecord();
    await settle();
    expect(session.state.get("error")).toBe("no microphone");
  });
});

describe("clone session: a save", () => {
  it("sends the trimmed clip with its words, then needs a new name", async () => {
    const sent: { name: string; bytes: number; transcript?: string }[] = [];
    const { session, saved, values } = setup({
      saveClip: ({ name, audio, transcript }) => {
        sent.push({ name, bytes: audio.size, transcript });
        return okAsync({ voice_id: "v1", requires_verification: false });
      },
    });
    await session.open(new Blob(), "nora.wav");
    session.save();
    // The form is busy: a second press does not save twice.
    session.save();
    await settle();
    // 10 s of 16-bit mono at 100 Hz, plus the header.
    expect(sent).toEqual([
      { name: "nora", bytes: 2044, transcript: "heard words" },
    ]);
    expect(saved).toEqual(["v1"]);
    expect(values().voiceName).toBe("");
    session.save();
    await settle();
    expect(sent).toHaveLength(1);
    expect(session.form.get("errors").voiceName).toBe(
      "Enter a name for this voice.",
    );
  });

  it("keeps a name typed during the save", async () => {
    const slow = pending<{
      voice_id: string;
      requires_verification: boolean;
    }>();
    const { session, type, values } = setup({ saveClip: () => slow.result });
    await session.open(new Blob(), "nora.wav");
    session.save();
    await settle();
    type("voiceName", "Next");
    slow.resolve({ voice_id: "v1", requires_verification: false });
    await settle();
    expect(values().voiceName).toBe("Next");
  });

  it("shows why a save failed and keeps the draft", async () => {
    const { session, saved, values } = setup({
      saveClip: () =>
        errAsync({ kind: "StudioApiError", message: "server said no" }),
    });
    await session.open(new Blob(), "nora.wav");
    session.save();
    await settle();
    expect(session.form.get("formError")).toBe("server said no");
    expect(values().voiceName).toBe("nora");
    expect(saved).toEqual([]);
  });

  it("asks for a reference, and does nothing with an engine that cannot clone", () => {
    const { session, engine } = setup();
    session.save();
    expect(session.state.get("error")).toContain("Record or upload");
    session.state.actions.feedbackCleared();
    engine.clones = false;
    session.save();
    expect(session.state.get("error")).toBeNull();
  });
});
