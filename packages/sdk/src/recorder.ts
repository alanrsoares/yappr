import path from "node:path";
import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import { spawn } from "bun";

import type { RecordOptions } from "./types.js";

/** Failure capturing audio via ffmpeg. */
export type RecorderError = TaggedError<"RecorderError">;

/** ffmpeg args for 16 kHz mono capture from an avfoundation input device. */
const inputArgs = (deviceIndex: number) => [
  "ffmpeg",
  "-y",
  "-hide_banner",
  "-nostats",
  "-loglevel",
  "error",
  "-f",
  "avfoundation",
  "-i",
  `:${deviceIndex}`,
  "-ar",
  "16000",
  "-ac",
  "1",
];

/** Run ffmpeg until `signal` aborts. Rejects if ffmpeg exits on its own first. */
async function capture(args: string[], signal: AbortSignal): Promise<void> {
  const proc = spawn(args, { stdout: "ignore", stderr: "pipe" });
  const stderr = new Response(proc.stderr).text();
  const stop = () => proc.kill();
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  const code = await proc.exited;
  signal.removeEventListener("abort", stop);
  if (signal.aborted) return;
  const reason = (await stderr).trim().split("\n").at(-1) ?? "";
  throw new Error(`ffmpeg exited with code ${code}: ${reason}`);
}

export class AudioRecorder {
  /** Record one WAV file until `signal` aborts. */
  record(
    outputPath: string,
    deviceIndex: number,
    { signal }: RecordOptions,
  ): ResultAsync<void, RecorderError> {
    return tryAsync(
      () => capture([...inputArgs(deviceIndex), outputPath], signal),
      tagError("RecorderError"),
    );
  }

  /**
   * Record into consecutive `chunk-00000.wav`, `chunk-00001.wav`, … files of
   * `segmentSeconds` each in `dir`, with no gap between them, until `signal`
   * aborts. A chunk is complete once the next one exists.
   */
  recordSegments(
    dir: string,
    deviceIndex: number,
    segmentSeconds: number,
    { signal }: RecordOptions,
  ): ResultAsync<void, RecorderError> {
    const args = [
      ...inputArgs(deviceIndex),
      "-f",
      "segment",
      "-segment_time",
      String(segmentSeconds),
      "-reset_timestamps",
      "1",
      path.join(dir, "chunk-%05d.wav"),
    ];
    return tryAsync(() => capture(args, signal), tagError("RecorderError"));
  }
}
