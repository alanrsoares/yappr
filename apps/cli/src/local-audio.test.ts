import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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

const tmpRoot = mkdtempSync(path.join(tmpdir(), "yappr-audio-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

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

  it("fails clearly on an unsupported platform without spawning", async () => {
    const { spawn, calls } = fakeSpawn();
    const r = await createLocalAudio({ platform: "win32", spawn }).play(
      new Uint8Array(),
    );
    expect(isErr(r) && r.error.message).toContain("not supported on win32");
    expect(calls).toEqual([]);
  });
});
