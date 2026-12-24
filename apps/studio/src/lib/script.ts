import { okAsync, type ResultAsync } from "@onrails/result";
import { STREAM_SAMPLE_RATE } from "@yappr/sdk/speech";
import { WAV_HEADER_BYTES, wavHeader } from "./audio.js";

/** One paragraph of a take, and the bytes of the take's WAV that speak it. */
export interface Part {
  text: string;
  start: number;
  end: number;
}

/** Paragraph text to its 16-bit mono PCM at `STREAM_SAMPLE_RATE`. */
export type Spoken = ReadonlyMap<string, Blob>;

/** Silence between two paragraphs: 0.95 s, as in `yappr book`. */
const PAUSE = new Uint8Array(Math.round(0.95 * STREAM_SAMPLE_RATE) * 2);

/** A blank line starts a new paragraph. */
export const paragraphsOf = (script: string) =>
  script
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

/** What a script that failed halfway had spoken. */
export interface Unfinished {
  script: string;
  spoken: Spoken;
}

/**
 * Paragraphs that `takes` (newest first) and `unfinished` already speak, so that an edit
 * renders only what changed. When the newest take has this same script the user wants
 * another reading of it: then only a failed attempt at that reading counts.
 */
export function spokenIn(
  script: string,
  takes: readonly { text: string; blob: Blob; parts?: readonly Part[] }[],
  unfinished?: Unfinished | null,
): Spoken {
  if (takes[0]?.text === script)
    return unfinished?.script === script ? unfinished.spoken : new Map();
  // Oldest first, so that the newest reading of a paragraph wins.
  return new Map([
    ...[...takes]
      .reverse()
      .flatMap(({ blob, parts = [] }) =>
        parts.map((p) => [p.text, blob.slice(p.start, p.end)] as const),
      ),
    ...(unfinished?.spoken ?? []),
  ]);
}

/** One WAV of the paragraphs in order, with a pause between them. */
export function joinParagraphs(paragraphs: readonly string[], spoken: Spoken) {
  const audio: (Blob | Uint8Array<ArrayBuffer>)[] = [];
  const parts: Part[] = [];
  let at = WAV_HEADER_BYTES;
  for (const text of paragraphs) {
    const pcm = spoken.get(text) ?? new Blob();
    if (parts.length > 0) {
      audio.push(PAUSE);
      at += PAUSE.length;
    }
    audio.push(pcm);
    parts.push({ text, start: at, end: at + pcm.size });
    at += pcm.size;
  }
  const header = wavHeader(at - WAV_HEADER_BYTES, STREAM_SAMPLE_RATE);
  return { blob: new Blob([header, ...audio], { type: "audio/wav" }), parts };
}

/** Speak each paragraph that `spoken` lacks, one at a time until one fails, and join them all. */
export function speakScript<E>(
  paragraphs: readonly string[],
  spoken: Spoken,
  synthesize: (paragraph: string) => ResultAsync<ArrayBuffer, E>,
  /** Called with everything spoken so far, so that a failure loses nothing. */
  onSpoken: (spoken: Spoken) => void,
) {
  const missing = [...new Set(paragraphs)].filter((p) => !spoken.has(p));
  return missing
    .reduce<ResultAsync<Spoken, E>>(
      (before, text) =>
        before.flatMap((earlier) =>
          synthesize(text).map((pcm) => {
            const all = new Map(earlier).set(text, new Blob([pcm]));
            onSpoken(all);
            return all;
          }),
        ),
      okAsync(spoken),
    )
    .map((all) => joinParagraphs(paragraphs, all));
}
