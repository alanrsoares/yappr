import { describe, expect, mock, test } from "bun:test";
import { errAsync, okAsync, unwrapOk } from "@onrails/result";

import {
  createAudioRuntime,
  createPlaybackPort,
  resolveAudioPaths,
} from "./audio-runtime.js";

describe("resolveAudioPaths", () => {
  test("nested tmp wav paths under project root", () => {
    const p = resolveAudioPaths("/proj");
    expect(p.tmpDir).toBe("/proj/tmp");
    expect(p.inputWav).toBe("/proj/tmp/input.wav");
    expect(p.outputWav).toBe("/proj/tmp/output.wav");
  });
});

describe("createPlaybackPort", () => {
  test("stub spawn: playWav invokes afplay on darwin and awaits exit", async () => {
    const spawnFn = mock((_cmd: string[], _opts?: object) => ({
      kill: (): void => {},
      exited: Promise.resolve(0),
    }));
    const prev = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    const playback = createPlaybackPort(spawnFn as never);
    const played = playback.playWav("/tmp/x.wav");
    Object.defineProperty(process, "platform", { value: prev });
    expect(spawnFn).toHaveBeenCalled();
    const call = spawnFn.mock.calls[0];
    expect(call?.[0]).toEqual(["afplay", "/tmp/x.wav"]);
    await played;
  });
});

const SHOULD_NOT_RUN = { kind: "TtsError", message: "should not run" } as const;

describe("createAudioRuntime", () => {
  test("injected TTS port is used (no real HTTP)", async () => {
    const tts = {
      listVoices: () => okAsync(["af_test"]),
      synthesize: () => errAsync(SHOULD_NOT_RUN),
      transcribe: () => errAsync(SHOULD_NOT_RUN),
    };
    const rt = createAudioRuntime({
      projectRoot: "/tmp/yappr-fp-test",
      tts,
      playback: createPlaybackPort(
        () => ({ kill: () => {}, exited: Promise.resolve(0) }) as never,
      ),
      writeArrayBuffer: async () => {},
    });
    rt.ensureTmp();
    const voices = unwrapOk(await rt.tts.listVoices());
    expect(voices).toEqual(["af_test"]);
  });
});
