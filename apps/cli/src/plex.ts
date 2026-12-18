import path from "node:path";
import { isErr, type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import type { PlexConfig } from "@yappr/sdk/config";

/** Failure while probing, transferring, or refreshing a Plex audiobook. */
export type PlexPublishError = TaggedError<"PlexPublishError">;

const toPlexError = tagError("PlexPublishError");

export interface BookMeta {
  readonly title: string;
  readonly author?: string;
}

export interface PlexDestination {
  readonly dir: string;
  readonly file: string;
}

export interface PublishResult {
  readonly destination: string;
  readonly refreshed: boolean;
}

/** Command runner signature for SSH / rsync / ffprobe subprocesses. */
export type CommandRunner = (cmd: readonly string[]) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

const readTag = (
  tags: Record<string, unknown> | undefined,
  key: string,
): string | undefined => {
  const val = tags?.[key];
  return typeof val === "string" ? val.trim() || undefined : undefined;
};

/** Strip characters that break POSIX/Windows/Plex paths; fall back when empty. */
export function safeSegment(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "")
    .replace(/[/\\:*?"<>|\0]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return cleaned || fallback;
}

/** POSIX single-quote escaping for a remote shell argument. */
export const shellQuote = (arg: string): string =>
  `'${arg.replace(/'/g, "'\\''")}'`;

/** Standard Plex audiobook layout: `<libraryPath>/<Author>/<Title>/<Title><ext>`. */
export function plexDestination(
  libraryPath: string,
  meta: BookMeta,
  ext = ".m4b",
): PlexDestination {
  const author = safeSegment(meta.author, "Unknown Author");
  const title = safeSegment(meta.title, "Untitled");
  const dir = path.posix.join(libraryPath, author, title);
  return { dir, file: path.posix.join(dir, `${title}${ext}`) };
}

/** Run a command via Bun.spawn and capture stdout/stderr. */
export async function runSubprocess(cmd: readonly string[]) {
  const proc = Bun.spawn([...cmd], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

/** Read embedded `title` / `artist` tags from an audio file with `ffprobe`. */
export const probeBookMetadata = (
  file: string,
  exec: CommandRunner = runSubprocess,
): ResultAsync<Partial<BookMeta>, PlexPublishError> =>
  tryAsync(async () => {
    const res = await exec([
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format_tags=title,artist,album",
      "-of",
      "json",
      file,
    ]);
    if (res.exitCode !== 0) {
      throw new Error(
        `ffprobe failed (exit ${res.exitCode}): ${res.stderr.trim()}`,
      );
    }
    const raw: unknown = JSON.parse(res.stdout);
    const format =
      raw && typeof raw === "object" && "format" in raw
        ? (raw as { format?: unknown }).format
        : undefined;
    const tags =
      format &&
      typeof format === "object" &&
      "tags" in format &&
      format.tags &&
      typeof format.tags === "object"
        ? (format.tags as Record<string, unknown>)
        : undefined;
    const title = readTag(tags, "title") ?? readTag(tags, "album");
    const author = readTag(tags, "artist");
    return {
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
    };
  }, toPlexError);

/** Trigger a Plex library section scan over HTTP using `X-Plex-Token`. */
export const refreshPlexLibrary = (
  url: string,
  sectionId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): ResultAsync<void, PlexPublishError> =>
  tryAsync(async () => {
    const endpoint = `${url.replace(/\/+$/, "")}/library/sections/${encodeURIComponent(sectionId)}/refresh`;
    const res = await fetchImpl(endpoint, {
      method: "GET",
      headers: { "X-Plex-Token": token },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(
        `Plex refresh failed (${res.status} ${res.statusText})${body ? `: ${body}` : ""}`,
      );
    }
  }, toPlexError);

export interface PublishOptions {
  readonly file: string;
  readonly meta: BookMeta;
  readonly plex?: PlexConfig;
  readonly token?: string;
  readonly refresh?: boolean;
  readonly exec?: CommandRunner;
  readonly fetchImpl?: typeof fetch;
}

/** Upload an audiobook to the configured Plex host via SSH + rsync, then optionally refresh Plex. */
export function publishToPlex(
  options: PublishOptions,
): ResultAsync<PublishResult, PlexPublishError> {
  const {
    file,
    meta,
    plex,
    token,
    refresh = true,
    exec = runSubprocess,
    fetchImpl = fetch,
  } = options;
  const ssh = plex?.ssh?.trim();
  const libraryPath = plex?.library_path?.trim();
  if (!ssh || !libraryPath) {
    return tryAsync(async () => {
      throw new Error(
        'Plex target not configured. Add [plex] with ssh = "user@nas.local" and library_path = "/path/to/audiobooks" to ~/.config/yappr/config.toml.',
      );
    }, toPlexError);
  }
  const ext = path.extname(file) || ".m4b";
  const dest = plexDestination(libraryPath, meta, ext);

  return tryAsync(async () => {
    const mk = await exec(["ssh", ssh, `mkdir -p ${shellQuote(dest.dir)}`]);
    if (mk.exitCode !== 0) {
      throw new Error(
        `ssh mkdir failed (exit ${mk.exitCode}): ${mk.stderr.trim()}`,
      );
    }
    const sync = await exec([
      "rsync",
      "-av",
      "--protect-args",
      file,
      `${ssh}:${dest.file}`,
    ]);
    if (sync.exitCode !== 0) {
      throw new Error(
        `rsync failed (exit ${sync.exitCode}): ${sync.stderr.trim()}`,
      );
    }
    let refreshed = false;
    if (refresh && plex?.url && plex.section_id && token) {
      const r = await refreshPlexLibrary(
        plex.url,
        plex.section_id,
        token,
        fetchImpl,
      );
      if (isErr(r)) throw r.error;
      refreshed = true;
    }
    return {
      destination: `${ssh}:${dest.file}`,
      refreshed,
    };
  }, toPlexError);
}
