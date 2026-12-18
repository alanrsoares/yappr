import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { errAsync, okAsync } from "@onrails/result";

import {
  audiobook,
  type Book,
  bookSegments,
  chapterSpans,
  chunkText,
  ffmetadata,
  markdownBook,
  polishPcm,
  trimBounds,
  wavInfo,
  withoutGutenberg,
  withoutGutenbergText,
} from "./book.js";

/** 16-bit mono WAV of `samples` zero samples at `rate`. */
function wav(samples: number, rate = 24_000): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const put = (at: number, s: string) =>
    new Uint8Array(buf, at, s.length).set(new TextEncoder().encode(s));
  put(0, "RIFF");
  v.setUint32(4, 36 + samples * 2, true);
  put(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  put(36, "data");
  v.setUint32(40, samples * 2, true);
  return buf;
}

describe("markdownBook", () => {
  it("uses a lone top heading as the title and splits on the next level", () => {
    const book = markdownBook(
      "# My Book\n\n## One\n\nFirst **para**.\n\n### Aside\n\nMore.\n\n---\n\n## Two\n\nSecond.",
      "fallback",
    );
    expect(book).toEqual({
      title: "My Book",
      chapters: [
        { title: "One", paragraphs: ["First para.", "Aside", "More."] },
        { title: "Two", paragraphs: ["Second."] },
      ],
    });
  });

  it("splits on the top level when it repeats, keeping an untitled opening", () => {
    const book = markdownBook("Preface text.\n\n# A\n\nx.\n\n# B\n\ny.", "f");
    expect(book.title).toBe("f");
    expect(book.chapters.map((c) => c.title)).toEqual(["f", "A", "B"]);
  });

  it("reads plain text as one chapter and drops empty chapters", () => {
    expect(markdownBook("Just text.\n\nMore text.", "notes")).toEqual({
      title: "notes",
      chapters: [{ title: "notes", paragraphs: ["Just text.", "More text."] }],
    });
    expect(markdownBook("# A\n\n# B\n\ntext.", "f").chapters).toEqual([
      { title: "B", paragraphs: ["text."] },
    ]);
  });
});

describe("withoutGutenberg", () => {
  it("keeps only the text between the START and END markers", () => {
    const book: Book = {
      title: "t",
      chapters: [
        {
          title: "The Project Gutenberg eBook of X",
          paragraphs: [
            "This eBook is for the use of anyone.",
            "*** START OF THE PROJECT GUTENBERG EBOOK X ***",
            "X, by Y",
          ],
        },
        { title: "One", paragraphs: ["Body."] },
        {
          title: "",
          paragraphs: [
            "*** END OF THE PROJECT GUTENBERG EBOOK X ***",
            "License.",
          ],
        },
        { title: "Two", paragraphs: ["More license."] },
      ],
    };
    expect(withoutGutenberg(book).chapters).toEqual([
      { title: "", paragraphs: ["X, by Y"] },
      { title: "One", paragraphs: ["Body."] },
    ]);
  });

  it("matches markers markdown stripped of asterisks, and leaves other books alone", () => {
    const md = markdownBook(
      "Header.\n\n*** START OF THIS PROJECT GUTENBERG EBOOK X ***\n\nStory.\n\n*** END OF THIS PROJECT GUTENBERG EBOOK X ***\n\nLicense.",
      "x",
    );
    expect(withoutGutenberg(md).chapters).toEqual([
      { title: "", paragraphs: ["Story."] },
    ]);
    const plain = markdownBook("Just a story.", "x");
    expect(withoutGutenberg(plain)).toEqual(plain);
  });
});

describe("withoutGutenbergText", () => {
  it("cuts the header and footer even with no blank line around the markers", () => {
    const text =
      "Header.\n*** START OF THE PROJECT GUTENBERG EBOOK X ***\nStory starts.\nIt goes on.\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\nLicense.";
    expect(withoutGutenbergText(text)).toBe("Story starts.\nIt goes on.");
    expect(withoutGutenbergText("Just a story.")).toBe("Just a story.");
  });
});

describe("chunkText", () => {
  it("packs whole sentences up to the limit", () => {
    expect(chunkText('One. "Two!" Three? Four.', 12)).toEqual([
      'One. "Two!"',
      "Three? Four.",
    ]);
  });

  it("splits an over-long sentence at clause or word boundaries", () => {
    expect(chunkText("First clause; second clause, third bit. B.", 20)).toEqual(
      ["First clause;", "second clause,", "third bit. B."],
    );
    expect(chunkText("A very long sentence here. B.", 10)).toEqual([
      "A very",
      "long",
      "sentence",
      "here. B.",
    ]);
  });
});

describe("bookSegments", () => {
  it("speaks titles and sets longer pauses at paragraph and chapter ends", () => {
    const book: Book = {
      title: "t",
      chapters: [
        { title: "One", paragraphs: ["A. B.", "C."] },
        { title: "", paragraphs: ["D."] },
      ],
    };
    expect(bookSegments(book, 2)).toEqual([
      { text: "One", pause: 1.4, chapter: 0 },
      { text: "A.", pause: 0.5, chapter: 0 },
      { text: "B.", pause: 0.95, chapter: 0 },
      { text: "C.", pause: 2.2, chapter: 0 },
      { text: "D.", pause: 2.2, chapter: 1 },
    ]);
  });

  it("uses a shorter pause after mid-sentence clause splits", () => {
    const book: Book = {
      title: "t",
      chapters: [{ title: "", paragraphs: ["First clause; second clause."] }],
    };
    expect(bookSegments(book, 15)).toEqual([
      { text: "First clause;", pause: 0.28, chapter: 0 },
      { text: "second clause.", pause: 2.2, chapter: 0 },
    ]);
  });
});

describe("trimBounds and polishPcm", () => {
  it("trims excess leading/trailing silence while keeping a 45ms margin", () => {
    const rate = 1000; // 45ms = 45 samples
    const pcm = new Int16Array(200);
    for (let i = 80; i < 120; i++) pcm[i] = 4000;
    expect(trimBounds(pcm, rate)).toEqual({ start: 35, end: 165 });
  });

  it("levels RMS toward target without clipping and fades edges to near zero", () => {
    const rate = 1000;
    const pcm = new Int16Array(200);
    pcm.fill(1000);
    const out = polishPcm(pcm, rate);
    expect(out.length).toBe(200);
    expect(Math.abs(out[0] ?? 0)).toBeLessThan(100);
    expect(Math.abs(out[out.length - 1] ?? 0)).toBeLessThan(100);
    expect(out[100]).toBeGreaterThan(2000);
  });
});

describe("wavInfo", () => {
  it("finds the rate and the data chunk", () => {
    const buf = wav(100, 16_000);
    expect(wavInfo(buf, buf.byteLength)).toEqual({
      rate: 16_000,
      dataOffset: 44,
      dataBytes: 200,
    });
  });

  it("rejects non-WAV and non-mono-16-bit input", () => {
    expect(() => wavInfo(new ArrayBuffer(44), 44)).toThrow("Not a WAV");
    const stereo = wav(10);
    new DataView(stereo).setUint16(22, 2, true);
    expect(() => wavInfo(stereo, stereo.byteLength)).toThrow("16-bit mono");
  });
});

describe("chapterSpans and ffmetadata", () => {
  const book: Book = {
    title: "A=B; #1",
    author: "Ann",
    chapters: [
      { title: "One", paragraphs: ["x"] },
      { title: "", paragraphs: ["y"] },
    ],
  };
  const segments = [
    { text: "x", pause: 0.5, chapter: 0 },
    { text: "y", pause: 1, chapter: 1 },
  ];

  it("places each chapter at its first segment, pauses included", () => {
    expect(chapterSpans(book, segments, [1000, 2000], 1000)).toEqual([
      { title: "One", start: 0, end: 1500 },
      { title: "Chapter 2", start: 1500, end: 4500 },
    ]);
  });

  it("escapes metadata values", () => {
    const meta = ffmetadata(book, [{ title: "One", start: 0, end: 10 }]);
    expect(meta).toStartWith(";FFMETADATA1\ntitle=A\\=B\\; \\#1\n");
    expect(meta).toContain("artist=Ann");
    expect(meta).toContain(
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=10\ntitle=One",
    );
  });
});

describe("audiobook", () => {
  const book: Book = {
    title: "Test",
    chapters: [
      { title: "One", paragraphs: ["Hello there."] },
      { title: "Two", paragraphs: ["Goodbye."] },
    ],
  };

  // CI's Bun runner has no ffmpeg; this runs wherever yappr's own setup does.
  it.skipIf(!Bun.which("ffmpeg"))(
    "writes an m4b with chapters and resumes from the cache",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "yappr-book-"));
      const out = path.join(dir, "test.m4b");
      const said: string[] = [];
      const synthesize = (text: string) => {
        said.push(text);
        return okAsync(wav(24_000));
      };
      const opts = {
        book,
        out,
        cacheDir: path.join(dir, "cache"),
        cacheKey: "k",
      };
      await audiobook({ ...opts, synthesize });
      expect(said).toEqual(["One", "Hello there.", "Two", "Goodbye."]);

      const probe =
        await Bun.$`ffprobe -v error -show_chapters -of json ${out}`.json();
      expect(
        probe.chapters.map((c: { tags: { title: string } }) => c.tags.title),
      ).toEqual(["One", "Two"]);
      // 2 s of speech + 1.4 s and 2.2 s of pauses before chapter two.
      expect(Number(probe.chapters[1].start_time)).toBeCloseTo(5.6, 1);

      said.length = 0;
      await audiobook({ ...opts, synthesize });
      expect(said).toEqual([]);
    },
    30_000,
  );

  it.skipIf(!Bun.which("ffmpeg"))(
    "stops at a failed chunk and keeps what rendered",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "yappr-book-"));
      let calls = 0;
      const run = audiobook({
        book,
        out: path.join(dir, "x.m4b"),
        cacheDir: dir,
        cacheKey: "k",
        synthesize: () =>
          ++calls === 2 ? errAsync({ message: "boom" }) : okAsync(wav(10)),
      });
      await expect(run).rejects.toThrow(
        "Chunk 2 failed: boom. Rerun to resume.",
      );
      const wavs = [...new Bun.Glob("*.wav").scanSync(dir)];
      expect(wavs).toHaveLength(1);
    },
  );

  it("fails before rendering when ffmpeg is missing", async () => {
    const path_ = process.env.PATH;
    process.env.PATH = "";
    let calls = 0;
    try {
      await expect(
        audiobook({
          book,
          out: path.join(tmpdir(), "never.m4b"),
          cacheDir: path.join(tmpdir(), "yappr-never"),
          cacheKey: "k",
          synthesize: () => {
            calls++;
            return okAsync(wav(1));
          },
        }),
      ).rejects.toThrow("ffmpeg not found");
    } finally {
      process.env.PATH = path_;
    }
    expect(calls).toBe(0);
  });

  it("rejects an unknown output format before rendering", async () => {
    await expect(
      audiobook({
        book,
        out: "x.wav",
        cacheDir: "unused",
        cacheKey: "k",
        synthesize: () => okAsync(wav(1)),
      }),
    ).rejects.toThrow("Unsupported output x.wav");
  });
});
