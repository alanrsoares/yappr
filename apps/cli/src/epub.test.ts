import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { decodeEntities, epubBook, opfPackage, xhtmlChapter } from "./epub.js";

describe("decodeEntities", () => {
  it("decodes numeric and common named entities, leaving unknown ones", () => {
    expect(decodeEntities("&amp; &#8220;x&#x201D; &mdash; &bogus; &#0;")).toBe(
      "& “x” — &bogus; &#0;",
    );
  });
});

describe("xhtmlChapter", () => {
  it("takes a leading heading as the title and blocks as paragraphs", () => {
    const xhtml = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>skip</title><style>p{}</style></head>
<body><h2>Chapter &amp; One</h2><p>Hello <em>there</em>,<br/>friend.</p><div/><blockquote><p>Quote</p></blockquote>
<script>var a</script><p>  spaced
  out  </p></body></html>`;
    expect(xhtmlChapter(xhtml)).toEqual({
      title: "Chapter & One",
      paragraphs: ["Hello there, friend.", "Quote", "spaced out"],
    });
  });

  it("has no title when text comes before any heading", () => {
    expect(xhtmlChapter("<body><p>a</p><h1>b</h1></body>")).toEqual({
      title: "",
      paragraphs: ["a", "b"],
    });
  });
});

const OPF = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>My &amp; Book</dc:title><dc:title>Subtitle</dc:title><dc:creator>Ann</dc:creator><dc:creator>Bob</dc:creator></metadata>
<manifest><item id="c1" href="Text/ch%201.xhtml#top" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" properties="nav"/>
<item id="c2" href="Text/c2.xhtml"/><item id="notes" href="notes.xhtml"/></manifest>
<spine><itemref idref="nav"/><itemref idref="c1"/><itemref idref="notes" linear="no"/><itemref idref="c2"/></spine></package>`;

describe("opfPackage", () => {
  it("reads the first title and author and the linear spine without nav", () => {
    expect(opfPackage(OPF)).toEqual({
      title: "My & Book",
      author: "Ann",
      spine: ["Text/ch 1.xhtml", "Text/c2.xhtml"],
    });
  });

  it("decodes entities in hrefs and drops the EPUB2 guide's TOC document", () => {
    const opf = `<package><manifest><item id="toc" href="toc.xhtml"/><item id="a" href="Text/a&amp;b.xhtml"/><item id="m" href="main.xhtml"/></manifest>
<spine><itemref idref="toc"/><itemref idref="a"/><itemref idref="m"/></spine>
<guide><reference type="toc" href="toc.xhtml"/><reference type="text" href="main.xhtml#start"/></guide></package>`;
    expect(opfPackage(opf).spine).toEqual(["Text/a&b.xhtml", "main.xhtml"]);
  });

  it("keeps a guide TOC that points inside a larger document", () => {
    const opf = `<package><manifest><item id="m" href="main.xhtml"/></manifest><spine><itemref idref="m"/></spine>
<guide><reference type="toc" href="main.xhtml#contents"/></guide></package>`;
    expect(opfPackage(opf).spine).toEqual(["main.xhtml"]);
  });
});

describe("epubBook", () => {
  it("reads chapters in spine order and skips empty documents", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "yappr-epub-"));
    const src = path.join(dir, "src");
    await mkdir(path.join(src, "OEBPS/Text"), { recursive: true });
    await Bun.write(path.join(src, "mimetype"), "application/epub+zip");
    await Bun.write(
      path.join(src, "META-INF/container.xml"),
      `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    );
    await Bun.write(path.join(src, "OEBPS/content.opf"), OPF);
    await Bun.write(
      path.join(src, "OEBPS/Text/ch 1.xhtml"),
      "<body><h1>One</h1><p>First.</p></body>",
    );
    await Bun.write(
      path.join(src, "OEBPS/Text/c2.xhtml"),
      "<body><p>Second.</p></body>",
    );
    await Bun.write(
      path.join(src, "OEBPS/nav.xhtml"),
      "<body><p>TOC</p></body>",
    );
    const file = path.join(dir, "book.epub");
    await Bun.$`zip -qr ${file} .`.cwd(src);

    expect(await epubBook(file)).toEqual({
      title: "My & Book",
      author: "Ann",
      chapters: [
        { title: "One", paragraphs: ["First."] },
        { title: "", paragraphs: ["Second."] },
      ],
    });
  });

  it("fails with the entry it could not read", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "yappr-epub-"));
    await Bun.write(path.join(dir, "x.txt"), "x");
    const file = path.join(dir, "bad.epub");
    await Bun.$`zip -q ${file} x.txt`.cwd(dir);
    await expect(epubBook(file)).rejects.toThrow("META-INF/container.xml");
  });
});
