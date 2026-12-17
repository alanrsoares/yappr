import path from "node:path";

import type { Book, Chapter } from "./book.js";

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/** Decode numeric and common named entities; HTMLRewriter hands text over raw. */
export const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref] ?? whole;
    const code =
      ref[1]?.toLowerCase() === "x"
        ? Number.parseInt(ref.slice(2), 16)
        : Number.parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

const BLOCKS =
  "p, h1, h2, h3, h4, h5, h6, li, blockquote, div, dt, dd, pre, td";
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

/**
 * One XHTML spine document as a chapter: block elements become paragraphs, and
 * a heading before any paragraph becomes the title ("" when there is none).
 */
export function xhtmlChapter(xhtml: string): Chapter {
  const blocks: { text: string; heading: boolean }[] = [];
  let buffer = "";
  let heading = false;
  let skip = 0;
  const flush = () => {
    const text = decodeEntities(buffer).replace(/\s+/g, " ").trim();
    if (text) blocks.push({ text, heading });
    buffer = "";
    heading = false;
  };
  new HTMLRewriter()
    .on("head, script, style", {
      element(e) {
        skip++;
        e.onEndTag(() => {
          skip--;
        });
      },
    })
    .on(BLOCKS, {
      element(e) {
        flush();
        heading = HEADINGS.has(e.tagName);
        if (!e.selfClosing) e.onEndTag(flush);
      },
    })
    .on("br", {
      element() {
        buffer += " ";
      },
    })
    .onDocument({
      text(t) {
        if (!skip) buffer += t.text;
      },
    })
    .transform(xhtml);
  flush();
  const titled = blocks[0]?.heading === true;
  return {
    title: titled ? (blocks[0]?.text ?? "") : "",
    paragraphs: blocks.slice(titled ? 1 : 0).map((b) => b.text),
  };
}

interface Package {
  readonly title?: string;
  readonly author?: string;
  /** Spine document paths relative to the package file, in reading order. */
  readonly spine: readonly string[];
}

/** Title, first author and linear spine of an OPF package document. */
export function opfPackage(opf: string): Package {
  const hrefs = new Map<string, string>();
  const order: string[] = [];
  const tocs = new Set<string>();
  let title: string | undefined;
  let titles = 0;
  let author: string | undefined;
  let authors = 0;
  new HTMLRewriter()
    .on("dc\\:title", {
      element() {
        titles++;
      },
      text(t) {
        if (titles === 1) title = (title ?? "") + t.text;
      },
    })
    .on("dc\\:creator", {
      element() {
        authors++;
      },
      text(t) {
        if (authors === 1) author = (author ?? "") + t.text;
      },
    })
    .on("item", {
      element(e) {
        const id = e.getAttribute("id");
        const href = decodeEntities(e.getAttribute("href") ?? "");
        const nav = e.getAttribute("properties")?.split(" ").includes("nav");
        if (id && href && !nav) hrefs.set(id, href);
      },
    })
    .on("itemref", {
      element(e) {
        const id = e.getAttribute("idref");
        if (id && e.getAttribute("linear") !== "no") order.push(id);
      },
    })
    // EPUB2 has no nav property; its guide names the TOC. A TOC inside a larger
    // document (href with a fragment) stays, so no chapter text is dropped.
    .on("reference", {
      element(e) {
        const href = decodeEntities(e.getAttribute("href") ?? "");
        if (e.getAttribute("type") === "toc" && href && !href.includes("#"))
          tocs.add(href);
      },
    })
    .transform(opf);
  const clean = (s: string | undefined) =>
    s ? decodeEntities(s).replace(/\s+/g, " ").trim() || undefined : undefined;
  return {
    title: clean(title),
    author: clean(author),
    spine: order.flatMap((id) => {
      const href = hrefs.get(id);
      return href && !tocs.has(href)
        ? [decodeURIComponent(href.split("#")[0] ?? href)]
        : [];
    }),
  };
}

async function unzipText(file: string, entry: string): Promise<string> {
  // unzip reads entry names as wildcard patterns.
  const pattern = entry.replace(/[[\]*?\\]/g, "\\$&");
  const r = await Bun.$`unzip -p ${file} ${pattern}`.quiet().nothrow();
  if (r.exitCode !== 0)
    throw new Error(
      `Cannot read ${entry} from ${file}: ${r.stderr.toString().trim() || `unzip exit ${r.exitCode}`}`,
    );
  return r.stdout.toString();
}

/**
 * Read an EPUB (2 or 3) with the system `unzip`: chapters follow the spine,
 * skipping the nav document, non-linear items and documents with no text.
 */
export async function epubBook(file: string): Promise<Book> {
  const container = await unzipText(file, "META-INF/container.xml");
  let opfPath = "";
  new HTMLRewriter()
    .on("rootfile", {
      element(e) {
        opfPath ||= decodeEntities(e.getAttribute("full-path") ?? "");
      },
    })
    .transform(container);
  if (!opfPath)
    throw new Error(`${file}: no package document in container.xml`);
  const pkg = opfPackage(await unzipText(file, opfPath));
  const base = path.posix.dirname(opfPath);
  const chapters: Chapter[] = [];
  for (const href of pkg.spine) {
    const chapter = xhtmlChapter(
      await unzipText(file, path.posix.join(base, href)),
    );
    if (chapter.paragraphs.length) chapters.push(chapter);
  }
  return {
    title: pkg.title ?? path.basename(file, path.extname(file)),
    author: pkg.author,
    chapters,
  };
}
