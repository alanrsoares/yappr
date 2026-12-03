import { appendFile, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { isErr } from "@onrails/result";

import { recordSegments, transcribeFile } from "./services/yappr";

const CHUNK_SECONDS = 30;
const POLL_MS = 2000;

/** Offset of chunk `index` as `[mm:ss]`, or `[h:mm:ss]` past one hour. */
export function chunkStamp(index: number): string {
  const total = index * CHUNK_SECONDS;
  const h = Math.floor(total / 3600);
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return h ? `[${h}:${mm}:${ss}]` : `[${mm}:${ss}]`;
}

/** Chunk files safe to transcribe: ffmpeg may still write the newest one until recording stops. */
export function readyChunks(files: string[], stopped: boolean): string[] {
  const chunks = files.filter((f) => /^chunk-\d+\.wav$/.test(f)).sort();
  return stopped ? chunks : chunks.slice(0, -1);
}

interface ScribeOptions {
  deviceIndex: number;
  outPath: string;
  tmpDir: string;
  /** Resolves when the user stops the recording. */
  stop: Promise<unknown>;
  /** Summarise the full transcript; the result is appended to the notes. */
  summarize: (transcript: string) => Promise<string>;
}

/**
 * Record in gapless chunks, transcribe each chunk as it completes and append
 * it to `outPath`, then append a summary once the recording stops.
 */
export async function scribe({
  deviceIndex,
  outPath,
  tmpDir,
  stop,
  summarize,
}: ScribeOptions): Promise<void> {
  const dir = path.join(tmpDir, `scribe-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  await appendFile(
    outPath,
    `# Meeting notes, ${new Date().toISOString()}\n\n## Transcript\n`,
  );

  const controller = new AbortController();
  void stop.then(() => controller.abort());
  let recording = true;
  const recorded = Promise.resolve(
    recordSegments({
      dir,
      deviceIndex,
      segmentSeconds: CHUNK_SECONDS,
      recordSignal: controller.signal,
    }),
  ).finally(() => {
    recording = false;
  });

  const lines: string[] = [];
  let next = 0;
  let failures = 0;

  async function flush(stopped: boolean) {
    const ready = readyChunks(await readdir(dir), stopped);
    for (; next < ready.length; next++) {
      const file = ready[next] as string;
      const result = await transcribeFile(path.join(dir, file));
      if (isErr(result)) {
        failures++;
        console.error(`${file}: ${result.error.message}`);
        continue;
      }
      if (!result.value) continue;
      const line = `${chunkStamp(next)} ${result.value}`;
      lines.push(line);
      console.log(line);
      await appendFile(outPath, `\n${line}\n`);
    }
  }

  console.log(`Recording to ${outPath}. Press Enter to stop.`);
  try {
    while (recording) {
      await Promise.race([Bun.sleep(POLL_MS), recorded]);
      await flush(false);
    }
  } catch (e) {
    // A failed notes write must not leave ffmpeg recording.
    controller.abort();
    await recorded;
    throw e;
  }
  const result = await recorded;
  await flush(true);
  if (isErr(result)) {
    if (!next) await rm(dir, { recursive: true, force: true });
    const kept = next ? ` (audio kept in ${dir})` : "";
    throw new Error(`${result.error.message}${kept}`);
  }

  if (lines.length) {
    console.log("\nSummarising...");
    const summary = await summarize(lines.join("\n"));
    await appendFile(outPath, `\n## Summary\n\n${summary}\n`);
  }

  if (failures) {
    console.error(
      `${failures} chunk(s) failed to transcribe; audio kept in ${dir}`,
    );
  } else {
    await rm(dir, { recursive: true, force: true });
  }
  console.log(`Notes saved to ${outPath}`);
}
