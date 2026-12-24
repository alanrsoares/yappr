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
  opts: {
    stdin?: "pipe";
    stdout: "ignore" | "pipe";
    stderr: "ignore" | "pipe";
  },
) => {
  /** Only with `stdin: "pipe"`. */
  stdin?: {
    write(chunk: Uint8Array): unknown;
    flush(): unknown;
    end(): unknown;
  };
  stdout: ReadableStream<Uint8Array> | number | undefined;
  stderr: ReadableStream<Uint8Array> | number | undefined;
  exited: Promise<number>;
  kill(): void;
};

const text = (s: unknown) =>
  s instanceof ReadableStream ? new Response(s).text() : Promise.resolve("");

/** ffmpeg output args shared by every capture: 16 kHz mono, quiet. */
const CAPTURE_TAIL = ["-ar", "16000", "-ac", "1"];
const ffmpeg = (loglevel = "error") => [
  "ffmpeg",
  "-y",
  "-hide_banner",
  "-nostats",
  "-loglevel",
  loglevel,
];
const FFMPEG = ffmpeg();

/** Quieter than this counts as silence; room noise sits well below, speech well above. */
const SILENCE_FLOOR = "-35dB";

/**
 * Filter that logs `silence_start: <t>` once the input has been quiet for
 * `seconds`. `asetpts` restarts timestamps at 0 (device clocks don't), so
 * leading silence reports t ≈ 0.
 */
const silenceFilter = (seconds: number) => [
  "-af",
  `asetpts=N/SR/TB,silencedetect=noise=${SILENCE_FLOOR}:d=${seconds}`,
];

/** Silence that starts this late follows speech; earlier is the quiet before anyone talks. */
const SPEECH_SEEN_AFTER_S = 0.5;

/** True for a silencedetect line that marks the end of an utterance. */
export function endsUtterance(line: string): boolean {
  const m = line.match(/silence_start: (-?\d+(?:\.\d+)?)/);
  return m?.[1] !== undefined && Number(m[1]) >= SPEECH_SEEN_AFTER_S;
}

/** Feed each stderr line to `onLine` as it arrives; resolves with the last non-blank line. */
async function readLines(
  stream: unknown,
  onLine: (line: string) => void,
): Promise<string> {
  if (!(stream instanceof ReadableStream)) return "";
  let last = "";
  let pending = "";
  const take = (line: string) => {
    if (line.trim()) last = line;
    onLine(line);
  };
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    const parts = `${pending}${chunk}`.split(/\r?\n|\r/);
    pending = parts.pop() ?? "";
    parts.forEach(take);
  }
  if (pending) take(pending);
  return last;
}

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
  /** Plays raw 16-bit mono PCM from stdin, and waits when the input pauses. */
  streamPlayer: {
    bin: string;
    install: string;
    args: (rate: number) => string[];
  };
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
    // Not ffplay: it drops audio after a pause in the input.
    streamPlayer: {
      bin: "play",
      install: "brew install sox",
      args: (rate) => `-q -t raw -r ${rate} -e signed -b 16 -c 1 -`.split(" "),
    },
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
    streamPlayer: {
      bin: "aplay",
      install: "install alsa-utils",
      args: (rate) => `-q -t raw -f S16_LE -r ${rate} -c 1 -`.split(" "),
    },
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

/** The program that `playStream` needs, and how to get it. */
export const streamPlayerFor = (platform: NodeJS.Platform = process.platform) =>
  PLATFORMS[platform]?.streamPlayer;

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

  /**
   * Run ffmpeg until `signal` aborts, passing each stderr line to `onLine`.
   * Rejects if ffmpeg exits on its own first.
   */
  async function capture(
    args: string[],
    signal: AbortSignal,
    onLine: (line: string) => void = () => {},
  ): Promise<void> {
    const proc = spawn(args, { stdout: "ignore", stderr: "pipe" });
    const stderr = readLines(proc.stderr, onLine);
    const stop = () => proc.kill();
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    const code = await proc.exited;
    signal.removeEventListener("abort", stop);
    if (signal.aborted) return;
    throw new Error(
      `ffmpeg exited with code ${code}: ${(await stderr).trim()}`,
    );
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

    /**
     * Record until `signal` aborts, or, with `untilSilence`, until that many
     * seconds of quiet follow speech. Resolves with the 16 kHz mono WAV.
     */
    record: (
      device: string | undefined,
      signal: AbortSignal,
      { untilSilence }: { untilSilence?: number } = {},
    ) =>
      withPlatform(async (p): Promise<Blob> => {
        const wav = scratchPath("input.wav");
        const stop = new AbortController();
        const abort = () => stop.abort();
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
        try {
          await capture(
            [
              // silencedetect logs at info level.
              ...(untilSilence ? ffmpeg("info") : FFMPEG),
              ...(await p.input(device, run)),
              ...(untilSilence ? silenceFilter(untilSilence) : []),
              ...CAPTURE_TAIL,
              wav,
            ],
            stop.signal,
            (line) => {
              if (endsUtterance(line)) abort();
            },
          );
        } finally {
          signal.removeEventListener("abort", abort);
        }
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

    /**
     * Play raw 16-bit mono PCM while it arrives. Resolves when all of it has
     * played, or at once when `signal` aborts.
     */
    playStream: (
      audio: AsyncIterable<Uint8Array>,
      sampleRate: number,
      signal: AbortSignal,
    ) =>
      withPlatform(async ({ streamPlayer: { bin, args } }) => {
        let player: ReturnType<SpawnFn> | undefined;
        const pieces = audio[Symbol.asyncIterator]();
        const failure = (code: number) =>
          new Error(`${bin} exited with code ${code}`);
        // Ends a wait for audio: a stop resolves it, a player that fails rejects it.
        const cut = Promise.withResolvers<undefined>();
        cut.promise.catch(() => {});
        const stop = () => {
          player?.kill();
          cut.resolve(undefined);
        };
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
        try {
          for (;;) {
            const next = await Promise.race([pieces.next(), cut.promise]);
            if (!next || signal.aborted) return;
            if (next.done) break;
            if (!player) {
              player = spawn([bin, ...args(sampleRate)], {
                stdin: "pipe",
                stdout: "ignore",
                stderr: "ignore",
              });
              void player.exited.then((code) => {
                if (code) cut.reject(failure(code));
              });
            }
            player.stdin?.write(next.value);
            await Promise.race([player.stdin?.flush(), cut.promise]);
          }
          await player?.stdin?.end();
          const code = await player?.exited;
          if (code && !signal.aborted) throw failure(code);
        } catch (e) {
          // Stopping breaks the pipe and the audio's own request.
          if (!signal.aborted) throw e;
        } finally {
          signal.removeEventListener("abort", stop);
          player?.kill();
          // Not awaited: the audio can be in a wait that never ends.
          pieces.return?.().catch(() => {});
        }
      }),
  };
}

export type LocalAudio = ReturnType<typeof createLocalAudio>;
