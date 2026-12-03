import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { errAsync, type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import { spawn as bunSpawn } from "bun";

/** Capture, device listing or playback failed, or the platform is unsupported. */
export type LocalAudioError = TaggedError<"LocalAudioError">;

const toAudioError = tagError("LocalAudioError");

export interface AudioDevice {
  /** The value `--device` takes. */
  id: string;
  name: string;
}

export type SpawnFn = (
  cmd: string[],
  opts: { stdout: "ignore" | "pipe"; stderr: "ignore" | "pipe" },
) => {
  stdout: ReadableStream<Uint8Array> | number | undefined;
  stderr: ReadableStream<Uint8Array> | number | undefined;
  exited: Promise<number>;
  kill(): void;
};

const text = (s: unknown) =>
  s instanceof ReadableStream ? new Response(s).text() : Promise.resolve("");

/** ffmpeg output args shared by every capture: 16 kHz mono, quiet. */
const CAPTURE_TAIL = ["-ar", "16000", "-ac", "1"];
const FFMPEG = [
  "ffmpeg",
  "-y",
  "-hide_banner",
  "-nostats",
  "-loglevel",
  "error",
];

/** Parse `ffmpeg -f avfoundation -list_devices true -i ""` stderr. */
export function parseAvFoundationDevices(output: string): AudioDevice[] {
  const devices: AudioDevice[] = [];
  let inAudio = false;
  for (const line of output.split("\n")) {
    if (line.includes("AVFoundation audio devices:")) inAudio = true;
    else if (line.includes("AVFoundation video devices:")) inAudio = false;
    else if (inAudio) {
      const m = line.match(/\[(\d+)\]\s+(.+)$/);
      if (m?.[1] && m[2]) devices.push({ id: m[1], name: m[2].trim() });
    }
  }
  return devices;
}

/** Parse `pactl list short sources`: tab-separated `id name driver format state`. */
export const parsePactlSources = (output: string): AudioDevice[] =>
  output
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((cols) => /^\d+$/.test(cols[0] ?? "") && cols[1])
    .map((cols) => ({ id: cols[0] as string, name: cols[1] as string }));

interface PlatformAudio {
  player: string;
  listDevices: (run: Run) => Promise<AudioDevice[]>;
  /** ffmpeg input args for `device` (the id from listDevices), or the default input. */
  input: (device: string | undefined, run: Run) => Promise<string[]>;
}

type Run = (
  cmd: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

const PLATFORMS: Partial<Record<NodeJS.Platform, PlatformAudio>> = {
  darwin: {
    player: "afplay",
    listDevices: async (run) =>
      parseAvFoundationDevices(
        (
          await run([
            "ffmpeg",
            "-f",
            "avfoundation",
            "-list_devices",
            "true",
            "-i",
            "",
          ])
        ).stderr,
      ),
    input: async (device = "0") => {
      if (!/^\d+$/.test(device))
        throw new Error(
          `--device must be an index from \`yappr devices\`, got ${device}`,
        );
      return ["-f", "avfoundation", "-i", `:${device}`];
    },
  },
  linux: {
    player: "aplay",
    listDevices: async (run) => {
      const r = await run(["pactl", "list", "short", "sources"]);
      if (r.code !== 0) throw new Error(`pactl failed: ${r.stderr.trim()}`);
      return parsePactlSources(r.stdout);
    },
    input: async (device, run) => {
      if (device === undefined) return ["-f", "pulse", "-i", "default"];
      const found = (await PLATFORMS.linux?.listDevices(run))?.find(
        (d) => d.id === device,
      );
      // Never fall back to another device: a hotplug must not switch the mic silently.
      if (!found)
        throw new Error(
          `No input device with id ${device}; see \`yappr devices\`.`,
        );
      return ["-f", "pulse", "-i", found.name];
    },
  },
};

export interface LocalAudioOptions {
  platform?: NodeJS.Platform;
  spawn?: SpawnFn;
  /** Parent of the per-run scratch dir. */
  tmpRoot?: string;
}

/**
 * All audio subprocess work on this machine: capture, gapless segment capture,
 * device listing and playback. The platform is checked per call, so commands
 * that never touch audio work everywhere.
 */
export function createLocalAudio({
  platform = process.platform,
  spawn = bunSpawn as unknown as SpawnFn,
  tmpRoot = tmpdir(),
}: LocalAudioOptions = {}) {
  const run: Run = async (cmd) => {
    const proc = spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      text(proc.stdout),
      text(proc.stderr),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  };

  /** Run ffmpeg until `signal` aborts. Rejects if ffmpeg exits on its own first. */
  async function capture(args: string[], signal: AbortSignal): Promise<void> {
    const proc = spawn(args, { stdout: "ignore", stderr: "pipe" });
    const stderr = text(proc.stderr);
    const stop = () => proc.kill();
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    const code = await proc.exited;
    signal.removeEventListener("abort", stop);
    if (signal.aborted) return;
    const reason = (await stderr).trim().split("\n").at(-1) ?? "";
    throw new Error(`ffmpeg exited with code ${code}: ${reason}`);
  }

  function withPlatform<T>(
    f: (p: PlatformAudio) => Promise<T>,
  ): ResultAsync<T, LocalAudioError> {
    const p = PLATFORMS[platform];
    if (!p)
      return errAsync(
        toAudioError(new Error(`Local audio is not supported on ${platform}.`)),
      );
    return tryAsync(() => f(p), toAudioError);
  }

  let scratch: string | undefined;

  /** Path in this run's scratch dir. The dir is created on first use and removed on exit. */
  function scratchPath(name: string): string {
    if (!scratch) {
      const dir = mkdtempSync(path.join(tmpRoot, "yappr-"));
      scratch = dir;
      process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
      // Default SIGINT skips "exit" handlers; exit explicitly so cleanup runs.
      process.once("SIGINT", () => process.exit(130));
    }
    return path.join(scratch, name);
  }

  return {
    listInputDevices: () => withPlatform((p) => p.listDevices(run)),

    /** Record until `signal` aborts; resolves with the 16 kHz mono WAV. */
    record: (device: string | undefined, signal: AbortSignal) =>
      withPlatform(async (p): Promise<Blob> => {
        const wav = scratchPath("input.wav");
        await capture(
          [...FFMPEG, ...(await p.input(device, run)), ...CAPTURE_TAIL, wav],
          signal,
        );
        return Bun.file(wav);
      }),

    /**
     * Record consecutive `chunk-00000.wav`, `chunk-00001.wav`, … of
     * `segmentSeconds` each into `dir`, with no gap, until `signal` aborts.
     * A chunk is complete once the next one exists.
     */
    recordSegments: (
      dir: string,
      device: string | undefined,
      segmentSeconds: number,
      signal: AbortSignal,
    ) =>
      withPlatform(async (p) =>
        capture(
          [
            ...FFMPEG,
            ...(await p.input(device, run)),
            ...CAPTURE_TAIL,
            "-f",
            "segment",
            "-segment_time",
            String(segmentSeconds),
            "-reset_timestamps",
            "1",
            path.join(dir, "chunk-%05d.wav"),
          ],
          signal,
        ),
      ),

    /** Play WAV bytes; resolves when playback ends. */
    play: (wav: ArrayBuffer | Uint8Array) =>
      withPlatform(async (p) => {
        const file = scratchPath("output.wav");
        await Bun.write(file, wav);
        await spawn([p.player, file], { stdout: "ignore", stderr: "ignore" })
          .exited;
      }),
  };
}

export type LocalAudio = ReturnType<typeof createLocalAudio>;
