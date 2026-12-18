import { createHash } from "node:crypto";
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { isErr, type ResultAsync } from "@onrails/result";
import { markdownToNarrationBlocks } from "@yappr/lib/narration-text";

/** A chapter to narrate: its spoken title ("" for none) and its paragraphs. */
export interface Chapter {
  readonly title: string;
  readonly paragraphs: readonly string[];
}

export interface Book {
  readonly title: string;
  readonly author?: string;
  readonly chapters: readonly Chapter[];
}

/** One synthesize call: the text and the silence (seconds) that follows it. */
export interface Segment {
  readonly text: string;
  readonly pause: number;
  readonly chapter: number;
}

/** Longest chunk sent to the engine; long inputs make some engines drift. */
const MAX_CHUNK_CHARS = 400;
/** Seconds of silence after a clause split, sentence group, paragraph, chapter title and chapter. */
const PAUSE = {
  clause: 0.28,
  chunk: 0.5,
  paragraph: 0.95,
  title: 1.4,
  chapter: 2.2,
};
/** Terminal sentence punctuation (optional closing quote/bracket). */
const SENTENCE_END = /[.!?…]["'”’)\]]*$/;

/** Silence threshold (-55 dBFS) for trimming dead air without clipping soft consonants or breaths. */
const SILENCE_THRESHOLD = Math.round(32768 * 10 ** (-55 / 20));
/** Target active-speech RMS (-20 dBFS), peak ceiling (-1 dBFS), and gain clamp. */
const TARGET_RMS = 10 ** (-20 / 20);
const PEAK_CEILING = 10 ** (-1 / 20);
const MIN_GAIN = 0.5;
const MAX_GAIN = 2.5;
const TRIM_MARGIN_S = 0.045;
const FADE_S = 0.025;

/**
 * Chapters from markdown: the shallowest heading level splits chapters. When
 * that level has a single heading and deeper ones exist, it is the book title
 * and the next level splits chapters. Text before the first chapter heading
 * becomes a chapter named after the book. Deeper headings are read as text.
 */
export function markdownBook(markdown: string, fallbackTitle: string): Book {
  const blocks = markdownToNarrationBlocks(markdown);
  const depths = [
    ...new Set(blocks.flatMap((b) => (b.depth ? [b.depth] : []))),
  ].sort((a, b) => a - b);
  const top = depths[0];
  const titleBlock =
    top !== undefined &&
    depths.length > 1 &&
    blocks.filter((b) => b.depth === top).length === 1
      ? blocks.find((b) => b.depth === top)
      : undefined;
  const title = titleBlock?.text ?? fallbackTitle;
  const split = titleBlock ? depths[1] : top;

  const chapters: { title: string; paragraphs: string[] }[] = [];
  for (const block of blocks) {
    if (block === titleBlock) continue;
    if (
      block.depth !== undefined &&
      split !== undefined &&
      block.depth <= split
    )
      chapters.push({ title: block.text, paragraphs: [] });
    else {
      if (!chapters.length) chapters.push({ title, paragraphs: [] });
      chapters.at(-1)?.paragraphs.push(block.text);
    }
  }
  return { title, chapters: chapters.filter((c) => c.paragraphs.length) };
}

/** Project Gutenberg's body markers; markdown may already have eaten the asterisks. */
const GUTENBERG =
  /^(?:\*+\s*)?(START|END) OF (?:THE|THIS) PROJECT GUTENBERG E-?BOOK/i;
const gutenberg = (paragraph: string) =>
  GUTENBERG.exec(paragraph)?.[1]?.toUpperCase();

/**
 * Cut Project Gutenberg's license header and footer from plain text, line by
 * line, before markdown can join a marker with the body text next to it.
 */
export function withoutGutenbergText(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => gutenberg(l.trim()) === "START");
  const end = lines.findIndex(
    (l, i) => i > start && gutenberg(l.trim()) === "END",
  );
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/**
 * Drop Project Gutenberg's license header and footer: everything up to and
 * including the START marker, and everything from the END marker on. The
 * chapter that holds the START marker loses its (header) title.
 */
export function withoutGutenberg(book: Book): Book {
  const hasStart = book.chapters.some((c) =>
    c.paragraphs.some((p) => gutenberg(p) === "START"),
  );
  let state = hasStart ? "before" : "in";
  const chapters: Chapter[] = [];
  for (const chapter of book.chapters) {
    if (state === "after") break;
    const title = state === "in" ? chapter.title : "";
    const paragraphs: string[] = [];
    for (const paragraph of chapter.paragraphs) {
      const marker = gutenberg(paragraph);
      if (marker === "START" && state === "before") state = "in";
      else if (marker === "END") {
        state = "after";
        break;
      } else if (state === "in") paragraphs.push(paragraph);
    }
    if (paragraphs.length) chapters.push({ title, paragraphs });
  }
  return { ...book, chapters };
}

/** A sentence end: terminal punctuation, optional closing quote or bracket. */
const SENTENCE_BREAK = /(?<=[.!?…]["'”’)\]]*)\s+/;
/** Clause boundaries in order of preference when a single sentence exceeds `max`. */
const CLAUSE_BREAKS = [/(?<=[;:—–])\s+|(?<=—)/, /(?<=,)\s+/, /\s+/] as const;

function packParts(parts: readonly string[], max: number): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const last = out.at(-1);
    if (last !== undefined && last.length + 1 + trimmed.length <= max)
      out[out.length - 1] = `${last} ${trimmed}`;
    else out.push(trimmed);
  }
  return out;
}

function splitLong(text: string, max: number, level = 0): string[] {
  if (text.length <= max || level >= CLAUSE_BREAKS.length) return [text];
  const sep = CLAUSE_BREAKS[level];
  if (!sep) return [text];
  const pieces = packParts(text.split(sep), max);
  return pieces.flatMap((p) =>
    p.length > max ? splitLong(p, max, level + 1) : [p],
  );
}

/** Pack whole sentences into chunks of at most `max` characters, splitting over-long sentences at clauses. */
export function chunkText(text: string, max = MAX_CHUNK_CHARS): string[] {
  const sentences = text
    .split(SENTENCE_BREAK)
    .filter(Boolean)
    .flatMap((s) => (s.length > max ? splitLong(s, max) : [s]));
  return packParts(sentences, max);
}

/** Every chunk of the book in reading order, with the pause after each. */
export function bookSegments(book: Book, max = MAX_CHUNK_CHARS): Segment[] {
  return book.chapters.flatMap((chapter, index) => {
    const segments: Segment[] = chapter.title
      ? [{ text: chapter.title, pause: PAUSE.title, chapter: index }]
      : [];
    for (const paragraph of chapter.paragraphs) {
      const chunks = chunkText(paragraph, max);
      chunks.forEach((text, i) => {
        const pause =
          i === chunks.length - 1
            ? PAUSE.paragraph
            : SENTENCE_END.test(text)
              ? PAUSE.chunk
              : PAUSE.clause;
        segments.push({ text, pause, chapter: index });
      });
    }
    const last = segments.at(-1);
    if (last) segments[segments.length - 1] = { ...last, pause: PAUSE.chapter };
    return segments;
  });
}

/** PCM layout of a 16-bit mono WAV: sample rate and where its samples sit. */
export interface WavInfo {
  readonly rate: number;
  readonly dataOffset: number;
  readonly dataBytes: number;
}

/** Read a WAV header (`fileBytes` = whole file size, the header may be a prefix). */
export function wavInfo(header: ArrayBuffer, fileBytes: number): WavInfo {
  const view = new DataView(header);
  const tag = (at: number) =>
    String.fromCharCode(...new Uint8Array(header, at, 4));
  if (header.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
    throw new Error("Not a WAV file");
  let rate = 0;
  for (let at = 12; at + 8 <= header.byteLength; ) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") {
      const format = view.getUint16(at + 8, true);
      const channels = view.getUint16(at + 10, true);
      const bits = view.getUint16(at + 22, true);
      if (format !== 1 || channels !== 1 || bits !== 16)
        throw new Error("Expected 16-bit mono PCM WAV");
      rate = view.getUint32(at + 12, true);
    }
    if (id === "data") {
      if (!rate) throw new Error("WAV data before its fmt chunk");
      const dataOffset = at + 8;
      return {
        rate,
        dataOffset,
        dataBytes: Math.min(size, fileBytes - dataOffset),
      };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

/** Escape a value for an ffmpeg FFMETADATA1 file. */
const metaValue = (s: string) => s.replace(/[=;#\\\n]/g, "\\$&");

/** A chapter's place in the output, in milliseconds. */
export interface ChapterSpan {
  readonly title: string;
  readonly start: number;
  readonly end: number;
}

/** FFMETADATA1 text with the book's tags and one entry per chapter. */
export function ffmetadata(book: Book, spans: readonly ChapterSpan[]): string {
  const tags = [
    `title=${metaValue(book.title)}`,
    `album=${metaValue(book.title)}`,
    ...(book.author ? [`artist=${metaValue(book.author)}`] : []),
    "genre=Audiobook",
  ];
  const chapters = spans.map((span) =>
    [
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      `START=${span.start}`,
      `END=${span.end}`,
      `title=${metaValue(span.title)}`,
    ].join("\n"),
  );
  return `;FFMETADATA1\n${[tags.join("\n"), ...chapters].join("\n\n")}\n`;
}

/** Find `[start, end)` sample bounds trimming excess silence while keeping a short margin. */
export function trimBounds(
  pcm: Int16Array,
  rate: number,
): { readonly start: number; readonly end: number } {
  let first = -1;
  let last = -1;
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i] ?? 0) > SILENCE_THRESHOLD) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return { start: 0, end: pcm.length };
  const margin = Math.round(rate * TRIM_MARGIN_S);
  return {
    start: Math.max(0, first - margin),
    end: Math.min(pcm.length, last + 1 + margin),
  };
}

/**
 * Trim excess edge silence, gently level active-speech RMS (with -1 dBFS peak safety),
 * and apply a short raised-cosine fade-in/out so stitched chunks have no clicks or volume jumps.
 */
export function polishPcm(pcm: Int16Array, rate: number): Int16Array {
  const { start, end } = trimBounds(pcm, rate);
  const len = end - start;
  const out = new Int16Array(len);
  if (len === 0) return out;

  let sumSq = 0;
  let active = 0;
  let peak = 0;
  for (let i = start; i < end; i++) {
    const v = (pcm[i] ?? 0) / 32768;
    const av = Math.abs(v);
    if (av > peak) peak = av;
    if (Math.abs(pcm[i] ?? 0) > SILENCE_THRESHOLD) {
      sumSq += v * v;
      active++;
    }
  }

  let gain = 1;
  if (active > 0 && peak > 0) {
    const rms = Math.sqrt(sumSq / active);
    gain = Math.min(MAX_GAIN, Math.max(MIN_GAIN, TARGET_RMS / rms));
    if (peak * gain > PEAK_CEILING) gain = PEAK_CEILING / peak;
  }

  const fade = Math.min(Math.round(rate * FADE_S), Math.floor(len / 2));
  for (let i = 0; i < len; i++) {
    let env = 1;
    if (fade > 0 && i < fade) {
      env = 0.5 * (1 - Math.cos((Math.PI * (i + 0.5)) / fade));
    } else if (fade > 0 && i >= len - fade) {
      const k = len - 1 - i;
      env = 0.5 * (1 - Math.cos((Math.PI * (k + 0.5)) / fade));
    }
    const sample = Math.round((pcm[start + i] ?? 0) * gain * env);
    out[i] = Math.max(-32768, Math.min(32767, sample));
  }
  return out;
}

/** Where each chapter starts and ends, given every segment's audio length in samples. */
export function chapterSpans(
  book: Book,
  segments: readonly Segment[],
  samples: readonly number[],
  rate: number,
): ChapterSpan[] {
  const ms = (n: number) => Math.round((n / rate) * 1000);
  const starts = new Map<number, number>();
  let total = 0;
  segments.forEach((segment, i) => {
    if (!starts.has(segment.chapter)) starts.set(segment.chapter, ms(total));
    total += (samples[i] ?? 0) + Math.round(segment.pause * rate);
  });
  const begins = [...starts];
  return begins.map(([chapter, start], i) => ({
    // An untitled opening is front matter: label it with the book's title.
    title:
      book.chapters[chapter]?.title ||
      (chapter === 0 ? book.title : `Chapter ${chapter + 1}`),
    start,
    end: begins[i + 1]?.[1] ?? ms(total),
  }));
}

const CODECS: Readonly<Record<string, readonly string[]>> = {
  ".m4b": ["-c:a", "aac", "-b:a", "96k"],
  ".m4a": ["-c:a", "aac", "-b:a", "96k"],
  ".mp3": ["-c:a", "libmp3lame", "-b:a", "96k"],
};

/** Gentle broadcast glue: remove sub-rumble and smooth dynamic transitions across chunks. */
const MASTER_FILTER =
  "highpass=f=70,acompressor=threshold=-22dB:ratio=1.8:attack=25:release=180";

interface AudiobookOptions {
  readonly book: Book;
  readonly out: string;
  /** Rendered chunks live here, one WAV per chunk, so a rerun resumes. */
  readonly cacheDir: string;
  /** Engine, voice and settings; a change renders every chunk again. */
  readonly cacheKey: string;
  readonly synthesize: (
    text: string,
  ) => ResultAsync<ArrayBuffer, { message: string }>;
  readonly progress?: (done: number, total: number, cached: number) => void;
}

/**
 * Render every chunk through the server (cached by text and `cacheKey`), then
 * stream the PCM with its pauses into ffmpeg, which writes `out` with chapters.
 * A failed chunk stops the run; rerunning skips the chunks already rendered.
 */
export async function audiobook({
  book,
  out,
  cacheDir,
  cacheKey,
  synthesize,
  progress = () => {},
}: AudiobookOptions): Promise<void> {
  const codec = CODECS[path.extname(out).toLowerCase()];
  if (!codec)
    throw new Error(`Unsupported output ${out}: use .m4b, .m4a or .mp3`);
  // Checked first: finding ffmpeg missing after hours of rendering wastes them.
  if (!Bun.which("ffmpeg", { PATH: process.env.PATH ?? "" }))
    throw new Error("ffmpeg not found (brew install ffmpeg).");
  const segments = bookSegments(book);
  if (!segments.length) throw new Error("The book has no text to read.");
  await mkdir(cacheDir, { recursive: true });

  const files: string[] = [];
  let cached = 0;
  for (const segment of segments) {
    const hash = createHash("sha256")
      .update(`${cacheKey}\0${segment.text}`)
      .digest("hex")
      .slice(0, 32);
    const file = path.join(cacheDir, `${hash}.wav`);
    if (await Bun.file(file).exists()) cached++;
    else {
      const wav = await synthesize(segment.text);
      if (isErr(wav))
        throw new Error(
          `Chunk ${files.length + 1} failed: ${wav.error.message}. Rerun to resume.`,
        );
      // Write then rename, so an interrupted write never looks like a rendered chunk.
      // The pid keeps two runs of the same book from sharing a temp file.
      const part = `${file}.${process.pid}.part`;
      await Bun.write(part, wav.value);
      await rename(part, file);
    }
    files.push(file);
    progress(files.length, segments.length, cached);
  }

  const infos = await Promise.all(
    files.map(async (file) => {
      const f = Bun.file(file);
      return wavInfo(await f.slice(0, 4096).arrayBuffer(), f.size);
    }),
  );
  const rate = infos[0]?.rate ?? 0;
  if (infos.some((i) => i.rate !== rate))
    throw new Error(
      `Chunks in ${cacheDir} differ in sample rate; delete it and rerun.`,
    );

  const meta = path.join(cacheDir, "chapters.txt");
  const samples: number[] = [];
  for (const [i, file] of files.entries()) {
    const info = infos[i] as WavInfo;
    const raw = await Bun.file(file)
      .slice(info.dataOffset, info.dataOffset + info.dataBytes)
      .arrayBuffer();
    const { start, end } = trimBounds(new Int16Array(raw), rate);
    samples.push(end - start);
  }
  await Bun.write(
    meta,
    ffmetadata(book, chapterSpans(book, segments, samples, rate)),
  );
  const ffmpeg = Bun.spawn(
    [
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...["-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "pipe:0"],
      ...[
        "-i",
        meta,
        "-map",
        "0:a",
        "-map_metadata",
        "1",
        "-map_chapters",
        "1",
      ],
      "-af",
      MASTER_FILTER,
      ...codec,
      out,
    ],
    { stdin: "pipe", stdout: "ignore", stderr: "pipe" },
  );
  async function feed() {
    try {
      for (const [i, file] of files.entries()) {
        const info = infos[i] as WavInfo;
        const pause = (segments[i] as Segment).pause;
        const raw = await Bun.file(file)
          .slice(info.dataOffset, info.dataOffset + info.dataBytes)
          .arrayBuffer();
        const polished = polishPcm(new Int16Array(raw), rate);
        ffmpeg.stdin.write(
          new Uint8Array(
            polished.buffer,
            polished.byteOffset,
            polished.byteLength,
          ),
        );
        ffmpeg.stdin.write(new Uint8Array(Math.round(pause * rate) * 2));
        await ffmpeg.stdin.flush();
      }
    } finally {
      await ffmpeg.stdin.end();
    }
  }
  // A dead ffmpeg also breaks the pipe: report its own error first.
  const [fed, code] = await Promise.all([
    feed().then(
      () => undefined,
      (e: unknown) => e,
    ),
    ffmpeg.exited,
  ]);
  if (code !== 0)
    throw new Error(
      `ffmpeg failed: ${(await new Response(ffmpeg.stderr).text()).trim()}`,
    );
  if (fed) throw fed;
}
