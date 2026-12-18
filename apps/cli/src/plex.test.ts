import { describe, expect, it } from "bun:test";
import { isErr, isOk } from "@onrails/result";

import {
  type CommandRunner,
  plexDestination,
  probeBookMetadata,
  publishToPlex,
  refreshPlexLibrary,
  safeSegment,
  shellQuote,
} from "./plex.js";

describe("safeSegment", () => {
  it.each([
    ["Lewis Carroll", "Unknown Author", "Lewis Carroll"],
    [
      "Alice's Adventures: Part 1/2?",
      "Untitled",
      "Alice's Adventures Part 1 2",
    ],
    ["   ...   ", "Untitled", "Untitled"],
    [undefined, "Unknown Author", "Unknown Author"],
  ])("sanitizes %p → %p", (raw, fallback, expected) => {
    expect(safeSegment(raw, fallback)).toBe(expected);
  });
});

describe("shellQuote", () => {
  it("quotes spaces and apostrophes safely for POSIX sh", () => {
    expect(
      shellQuote("/mnt/media/audiobooks/Lewis Carroll/Alice's Adventures"),
    ).toBe("'/mnt/media/audiobooks/Lewis Carroll/Alice'\\''s Adventures'");
  });
});

describe("plexDestination", () => {
  it("builds Author/Title/Title.m4b layout", () => {
    expect(
      plexDestination("/mnt/media/audiobooks", {
        title: "Alice's Adventures in Wonderland",
        author: "Lewis Carroll",
      }),
    ).toEqual({
      dir: "/mnt/media/audiobooks/Lewis Carroll/Alice's Adventures in Wonderland",
      file: "/mnt/media/audiobooks/Lewis Carroll/Alice's Adventures in Wonderland/Alice's Adventures in Wonderland.m4b",
    });
  });

  it("falls back to Unknown Author when author is absent", () => {
    expect(plexDestination("/books", { title: "Notes" }, ".mp3")).toEqual({
      dir: "/books/Unknown Author/Notes",
      file: "/books/Unknown Author/Notes/Notes.mp3",
    });
  });
});

describe("probeBookMetadata", () => {
  it("extracts title and artist from ffprobe JSON", async () => {
    const exec: CommandRunner = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({
        format: {
          tags: {
            title: "Alice's Adventures in Wonderland",
            artist: "Lewis Carroll",
          },
        },
      }),
      stderr: "",
    });
    const r = await probeBookMetadata("/tmp/alice.m4b", exec);
    expect(isOk(r) && r.value).toEqual({
      title: "Alice's Adventures in Wonderland",
      author: "Lewis Carroll",
    });
  });

  it("returns PlexPublishError when ffprobe fails", async () => {
    const exec: CommandRunner = async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "No such file",
    });
    const r = await probeBookMetadata("/tmp/missing.m4b", exec);
    expect(isErr(r) && r.error.kind).toBe("PlexPublishError");
  });
});

describe("refreshPlexLibrary", () => {
  it("calls the Plex section refresh endpoint with X-Plex-Token header", async () => {
    const calls: { url: string; token: string | null }[] = [];
    const fakeFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), token: headers.get("X-Plex-Token") });
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const r = await refreshPlexLibrary(
      "http://nas.local:32400/",
      "7",
      "secret-token",
      fakeFetch,
    );
    expect(isOk(r)).toBe(true);
    expect(calls).toEqual([
      {
        url: "http://nas.local:32400/library/sections/7/refresh",
        token: "secret-token",
      },
    ]);
  });
});

describe("publishToPlex", () => {
  it("errors cleanly when [plex] ssh or library_path is missing", async () => {
    const r = await publishToPlex({
      file: "/tmp/alice.m4b",
      meta: { title: "Alice" },
      plex: {},
    });
    expect(isErr(r) && r.error.message).toContain("[plex]");
  });

  it("runs ssh mkdir, rsync with --protect-args, and Plex refresh", async () => {
    const cmds: (readonly string[])[] = [];
    const exec: CommandRunner = async (cmd) => {
      cmds.push(cmd);
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const refreshed: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      refreshed.push(String(input));
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const r = await publishToPlex({
      file: "/home/u/alice.m4b",
      meta: {
        title: "Alice's Adventures in Wonderland",
        author: "Lewis Carroll",
      },
      plex: {
        ssh: "alan@nas.local",
        library_path: "/mnt/media/audiobooks",
        url: "http://nas.local:32400",
        section_id: "5",
      },
      token: "tok",
      exec,
      fetchImpl: fakeFetch,
    });

    expect(isOk(r) && r.value).toEqual({
      destination:
        "alan@nas.local:/mnt/media/audiobooks/Lewis Carroll/Alice's Adventures in Wonderland/Alice's Adventures in Wonderland.m4b",
      refreshed: true,
    });
    expect(cmds).toEqual([
      [
        "ssh",
        "alan@nas.local",
        "mkdir -p '/mnt/media/audiobooks/Lewis Carroll/Alice'\\''s Adventures in Wonderland'",
      ],
      [
        "rsync",
        "-av",
        "--protect-args",
        "/home/u/alice.m4b",
        "alan@nas.local:/mnt/media/audiobooks/Lewis Carroll/Alice's Adventures in Wonderland/Alice's Adventures in Wonderland.m4b",
      ],
    ]);
    expect(refreshed).toEqual([
      "http://nas.local:32400/library/sections/5/refresh",
    ]);
  });
});
