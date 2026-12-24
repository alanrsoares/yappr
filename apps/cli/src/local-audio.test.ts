import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isErr, unwrapOk } from "@onrails/result";

import {
  createLocalAudio,
  endsUtterance,
  parseAvFoundationDevices,
  parsePactlSources,
  type SpawnFn,
} from "./local-audio.js";

const PACTL = [
  "1\talsa_output.pci.monitor\tmodule-alsa-card.c\ts16le 2ch 48000Hz\tSUSPENDED",
  "3\talsa_input.usb-mic\tmodule-alsa-card.c\ts16le 1ch 48000Hz\tRUNNING",
  "",
].join("\n");

/** Fake spawn: records argv; `pactl` prints PACTL; everything else exits 0. */
function fakeSpawn() {
  const calls: string[][] = [];
  const spawn: SpawnFn = (cmd) => {
    calls.push(cmd);
    const out = cmd[0] === "pactl" ? PACTL : "";
    return {
      stdout: new Response(out).body ?? undefined,
      stderr: new Response("").body ?? undefined,
      exited: Promise.resolve(0),
      kill: () => {},
    };
  };
  return { spawn, calls };
}

const tmpRoot = mkdtempSync(path.join(tmpdir(), "yappr-audio-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

const aborted = () => {
  const c = new AbortController();
  c.abort();
  return c.signal;
};

describe("endsUtterance", () => {
  it.each([
    ["[silencedetect @ 0x1] silence_start: 3.21", true],
    ["[silencedetect @ 0x1] silence_start: 0", false],
    ["[silencedetect @ 0x1] silence_start: -0.02", false],
    ["[silencedetect @ 0x1] silence_end: 4 | silence_duration: 1", false],
    ["Stream #0:0: Audio: pcm_s16le", false],
  ])("%s → %p", (line, expected) => {
    expect(endsUtterance(line)).toBe(expected);
  });
});

describe("parsers", () => {
  it("reads avfoundation audio devices only", () => {
    const out = [
      "[AVFoundation indev @ 0x1] AVFoundation video devices:",
      "[AVFoundation indev @ 0x1] [0] FaceTime HD Camera",
      "[AVFoundation indev @ 0x1] AVFoundation audio devices:",
      "[AVFoundation indev @ 0x1] [0] MacBook Pro Microphone",
      "[AVFoundation indev @ 0x1] [1] BlackHole 2ch",
    ].join("\n");
    expect(parseAvFoundationDevices(out)).toEqual([
      { id: "0", name: "MacBook Pro Microphone" },
      { id: "1", name: "BlackHole 2ch" },
    ]);
  });

  it("reads pactl source ids with gaps and monitors", () => {
    expect(parsePactlSources(PACTL)).toEqual([
      { id: "1", name: "alsa_output.pci.monitor" },
      { id: "3", name: "alsa_input.usb-mic" },
    ]);
  });
});

describe("createLocalAudio", () => {
  it.each([
    ["darwin", undefined, ["-f", "avfoundation", "-i", ":0"]],
    ["darwin", "2", ["-f", "avfoundation", "-i", ":2"]],
    ["linux", undefined, ["-f", "pulse", "-i", "default"]],
    ["linux", "3", ["-f", "pulse", "-i", "alsa_input.usb-mic"]],
  ] as const)("%s --device %s → %o", async (platform, device, input) => {
    const { spawn, calls } = fakeSpawn();
    const audio = createLocalAudio({ platform, spawn, tmpRoot });
    const wav = unwrapOk(await audio.record(device, aborted()));
    const ffmpeg = calls.find((c) => c[0] === "ffmpeg") ?? [];
    expect(ffmpeg.join(" ")).toContain(input.join(" "));
    expect((wav as { name?: string }).name).toBe(ffmpeg.at(-1));
    expect(ffmpeg.at(-1)).toStartWith(tmpRoot);
  });

  it("fails on an unknown Linux device id instead of picking another", async () => {
    const { spawn, calls } = fakeSpawn();
    const r = await createLocalAudio({ platform: "linux", spawn }).record(
      "2",
      aborted(),
    );
    expect(isErr(r) && r.error.message).toContain("No input device with id 2");
    expect(calls.some((c) => c[0] === "ffmpeg")).toBe(false);
  });

  it("rejects a non-numeric macOS device", async () => {
    const { spawn } = fakeSpawn();
    const r = await createLocalAudio({ platform: "darwin", spawn }).record(
      "mic",
      aborted(),
    );
    expect(isErr(r)).toBe(true);
  });

  it.each([
    ["darwin", "afplay"],
    ["linux", "aplay"],
  ] as const)("plays bytes with the %s player", async (platform, player) => {
    const { spawn, calls } = fakeSpawn();
    const bytes = new Uint8Array([1, 2, 3]);
    unwrapOk(await createLocalAudio({ platform, spawn, tmpRoot }).play(bytes));
    const [cmd, file] = calls[0] ?? [];
    expect(cmd).toBe(player);
    expect(new Uint8Array(await Bun.file(file ?? "").arrayBuffer())).toEqual(
      bytes,
    );
  });

  /** Spawn whose player takes stdin and exits when its input ends, it is killed or it `dies`. */
  function fakePlayer(code = 0) {
    const written: number[] = [];
    const calls: string[][] = [];
    let killed = false;
    let exit = Promise.withResolvers<number>();
    const spawn: SpawnFn = (cmd) => {
      calls.push(cmd);
      exit = Promise.withResolvers<number>();
      return {
        stdin: {
          write: (chunk) => written.push(...chunk),
          flush: () => {},
          end: () => exit.resolve(code),
        },
        stdout: undefined,
        stderr: undefined,
        exited: exit.promise,
        kill: () => {
          killed = true;
          exit.resolve(143);
        },
      };
    };
    const dies = () => exit.resolve(code);
    return { spawn, calls, written, killed: () => killed, dies };
  }

  async function* pieces() {
    yield new Uint8Array([1, 2]);
    yield new Uint8Array([3, 4]);
  }

  it.each([
    ["darwin", "play"],
    ["linux", "aplay"],
  ] as const)("streams PCM into one %s player", async (platform, bin) => {
    const fake = fakePlayer();
    const audio = createLocalAudio({ platform, spawn: fake.spawn });
    const { signal } = new AbortController();
    unwrapOk(await audio.playStream(pieces(), 24_000, signal));
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.[0]).toBe(bin);
    expect(fake.calls[0]).toContain("24000");
    expect(fake.written).toEqual([1, 2, 3, 4]);
  });

  it("reports a stream player that fails, and starts none without audio", async () => {
    const fake = fakePlayer(2);
    const audio = createLocalAudio({ platform: "darwin", spawn: fake.spawn });
    const { signal } = new AbortController();
    const r = await audio.playStream(pieces(), 24_000, signal);
    expect(isErr(r) && r.error.message).toBe("play exited with code 2");
    unwrapOk(await audio.playStream((async function* () {})(), 24_000, signal));
    expect(fake.calls).toHaveLength(1);
  });

  it("kills the stream player at once when stopped", async () => {
    const fake = fakePlayer();
    const audio = createLocalAudio({ platform: "darwin", spawn: fake.spawn });
    const stop = new AbortController();
    const cut = Promise.withResolvers<never>();
    const playing = audio.playStream(
      (async function* () {
        yield new Uint8Array([1, 2]);
        await cut.promise;
      })(),
      24_000,
      stop.signal,
    );
    await Bun.sleep(1);
    stop.abort();
    expect(fake.killed()).toBe(true);
    // The audio still waits for its next piece.
    unwrapOk(await playing);
    // Its own request ends with an error, which is not a failure here.
    cut.reject(new Error("aborted"));
    await Bun.sleep(1);
  });

  it("reports a player that fails while it waits for more audio", async () => {
    const fake = fakePlayer(2);
    const audio = createLocalAudio({ platform: "darwin", spawn: fake.spawn });
    const playing = audio.playStream(
      (async function* () {
        yield new Uint8Array([1, 2]);
        await new Promise(() => {});
      })(),
      24_000,
      new AbortController().signal,
    );
    await Bun.sleep(1);
    fake.dies();
    const r = await playing;
    expect(isErr(r) && r.error.message).toBe("play exited with code 2");
  });

  it("stops recording itself once silence follows speech", async () => {
    const calls: string[][] = [];
    let killed = false;
    const spawn: SpawnFn = (cmd) => {
      calls.push(cmd);
      let exit: (code: number) => void = () => {};
      const exited = new Promise<number>((r) => {
        exit = r;
      });
      // Leading silence, speech, then a pause split across two reads.
      const lines = [
        "[silencedetect @ 0x1] silence_start: 0\n",
        "[silencedetect @ 0x1] silence_end: 1.4 | silence_duration: 1.4\n[silence",
        "detect @ 0x1] silence_start: 3.2\n",
      ];
      return {
        stdout: undefined,
        stderr: new ReadableStream({
          start(c) {
            for (const l of lines) c.enqueue(new TextEncoder().encode(l));
          },
          cancel() {},
        }),
        exited,
        kill: () => {
          killed = true;
          exit(255);
        },
      };
    };
    const audio = createLocalAudio({ platform: "darwin", spawn, tmpRoot });
    const never = new AbortController().signal;
    unwrapOk(await audio.record("0", never, { untilSilence: 1.2 }));
    expect(killed).toBe(true);
    const args = (calls[0] ?? []).join(" ");
    expect(args).toContain("-loglevel info");
    expect(args).toContain("silencedetect=noise=-35dB:d=1.2");
  });

  it("fails clearly on an unsupported platform without spawning", async () => {
    const { spawn, calls } = fakeSpawn();
    const r = await createLocalAudio({ platform: "win32", spawn }).play(
      new Uint8Array(),
    );
    expect(isErr(r) && r.error.message).toContain("not supported on win32");
    expect(calls).toEqual([]);
  });
});
