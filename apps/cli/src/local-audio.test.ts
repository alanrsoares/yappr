import { describe, expect, it } from "bun:test";
import { isErr, unwrapOk } from "@onrails/result";

import {
  createLocalAudio,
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

const aborted = () => {
  const c = new AbortController();
  c.abort();
  return c.signal;
};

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
    const audio = createLocalAudio({ platform, spawn });
    unwrapOk(await audio.record("/x.wav", device, aborted()));
    const ffmpeg = calls.find((c) => c[0] === "ffmpeg") ?? [];
    expect(ffmpeg.join(" ")).toContain(input.join(" "));
    expect(ffmpeg.at(-1)).toBe("/x.wav");
  });

  it("fails on an unknown Linux device id instead of picking another", async () => {
    const { spawn, calls } = fakeSpawn();
    const r = await createLocalAudio({ platform: "linux", spawn }).record(
      "/x.wav",
      "2",
      aborted(),
    );
    expect(isErr(r) && r.error.message).toContain("No input device with id 2");
    expect(calls.some((c) => c[0] === "ffmpeg")).toBe(false);
  });

  it("rejects a non-numeric macOS device", async () => {
    const { spawn } = fakeSpawn();
    const r = await createLocalAudio({ platform: "darwin", spawn }).record(
      "/x.wav",
      "mic",
      aborted(),
    );
    expect(isErr(r)).toBe(true);
  });

  it.each([
    ["darwin", "afplay"],
    ["linux", "aplay"],
  ] as const)("plays with the %s player", async (platform, player) => {
    const { spawn, calls } = fakeSpawn();
    unwrapOk(await createLocalAudio({ platform, spawn }).play("/o.wav"));
    expect(calls).toEqual([[player, "/o.wav"]]);
  });

  it("fails clearly on an unsupported platform without spawning", async () => {
    const { spawn, calls } = fakeSpawn();
    const r = await createLocalAudio({ platform: "win32", spawn }).play(
      "/o.wav",
    );
    expect(isErr(r) && r.error.message).toContain("not supported on win32");
    expect(calls).toEqual([]);
  });
});
