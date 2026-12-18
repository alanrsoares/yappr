import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  err,
  ok,
  type Result,
  type ResultAsync,
  tryAsync,
} from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import { z } from "zod";

import { configDir } from "./paths.js";
import { DEFAULT_SERVER_URL } from "./speech.js";

const ServerUrlSchema = z.url({ protocol: /^https?$/ });

/** CLI defaults from the `[cli]` table; flags override them. Server keys sit at the top level. */
export const CliConfigSchema = z
  .object({
    voice: z.string().describe("Default TTS voice id (--voice)."),
    speed: z.number().positive().describe("Default TTS speed (--speed)."),
    provider: z
      .enum(["ollama", "openrouter"])
      .describe("Default chat provider (--provider)."),
    model: z.string().describe("Default chat model (--model)."),
    device: z.string().describe("Default mic id (--device)."),
    server: ServerUrlSchema.describe(
      `Yappr server URL (default ${DEFAULT_SERVER_URL}). YAPPR_SERVER_URL overrides it.`,
    ),
  })
  .partial()
  .strict();
export type CliConfig = z.infer<typeof CliConfigSchema>;

/** JSON Schema of the `[cli]` table, for config.schema.json. */
export function cliJsonSchema() {
  const { $schema: _, ...schema } = z.toJSONSchema(CliConfigSchema, {
    io: "input",
  });
  return schema;
}

/** Plex audiobook library target from the `[plex]` table. */
export const PlexConfigSchema = z
  .object({
    ssh: z
      .string()
      .min(1)
      .describe(
        "SSH target for the Plex host (e.g. 'alan@nas.local' or an ~/.ssh/config alias).",
      ),
    library_path: z
      .string()
      .min(1)
      .describe("Remote audiobook library root path on the Plex host."),
    url: ServerUrlSchema.describe(
      "Plex server URL for triggering library scans (e.g. 'http://nas.local:32400').",
    ),
    section_id: z
      .union([z.string().min(1), z.number().int().positive()])
      .transform(String)
      .describe("Plex library section ID to refresh after upload."),
    token: z
      .string()
      .min(1)
      .describe(
        "Plex X-Plex-Token (optional; YAPPR_PLEX_TOKEN or PLEX_TOKEN env var overrides it).",
      ),
  })
  .partial()
  .strict();
export type PlexConfig = z.infer<typeof PlexConfigSchema>;

/** JSON Schema of the `[plex]` table, for config.schema.json. */
export function plexJsonSchema() {
  const { $schema: _, ...schema } = z.toJSONSchema(PlexConfigSchema, {
    io: "input",
  });
  return schema;
}

const ConfigFileSchema = z.object({
  cli: CliConfigSchema.default({}),
  plex: PlexConfigSchema.optional(),
  // The server's key, shared so a CLI on the same machine can send it.
  api_key: z.string().optional(),
  host: z.string().optional(),
  tts_backend: z.string().optional(),
  stt_backend: z.string().optional(),
  breeze_url: z.string().optional(),
});

/** What the CLI reads from `config.toml`: its `[cli]` table, optional `[plex]` table, and shared server keys. */
export interface ConfigFile {
  cli: CliConfig;
  plex?: PlexConfig;
  apiKey?: string;
  host?: string;
  ttsBackend?: string;
  sttBackend?: string;
  breezeUrl?: string;
}

/** The config file exists but is not valid TOML or has bad `[cli]` values. */
export type ConfigFileError = TaggedError<"ConfigFileError">;

export const configFilePath = (): string =>
  path.join(configDir(), "config.toml");

/** Read the `[cli]` table and `api_key` of `config.toml`. A missing file gives `{ cli: {} }`. */
export const loadConfig = (
  file: string = configFilePath(),
): ResultAsync<ConfigFile, ConfigFileError> =>
  tryAsync(
    async (): Promise<ConfigFile> => {
      const f = Bun.file(file);
      if (!(await f.exists())) return { cli: {} };
      const parsed = ConfigFileSchema.safeParse(Bun.TOML.parse(await f.text()));
      if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
      const apiKey = parsed.data.api_key?.trim();
      const host = parsed.data.host?.trim();
      const ttsBackend = parsed.data.tts_backend?.trim();
      const sttBackend = parsed.data.stt_backend?.trim();
      const breezeUrl = parsed.data.breeze_url?.trim();
      return {
        cli: parsed.data.cli,
        ...(parsed.data.plex ? { plex: parsed.data.plex } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(host ? { host } : {}),
        ...(ttsBackend ? { ttsBackend } : {}),
        ...(sttBackend ? { sttBackend } : {}),
        ...(breezeUrl ? { breezeUrl } : {}),
      };
    },
    (cause) => {
      const e = tagError("ConfigFileError")(cause);
      return { ...e, message: `Invalid ${file}: ${e.message}` };
    },
  );

/** A `YAPPR_SERVER_URL` that is not an http(s) URL. */
export type ServerUrlError = TaggedError<"ServerUrlError">;

/** The speech server URL: `YAPPR_SERVER_URL` (blank counts as unset), then `[cli] server`, then the default. */
export function resolveServerUrl(
  env: string | undefined,
  config: CliConfig,
): Result<string, ServerUrlError> {
  const fromEnv = env?.trim();
  if (!fromEnv) return ok(config.server ?? DEFAULT_SERVER_URL);
  return ServerUrlSchema.safeParse(fromEnv).success
    ? ok(fromEnv)
    : err({
        kind: "ServerUrlError",
        message: `YAPPR_SERVER_URL must be an http(s) URL, got "${fromEnv}".`,
      });
}

/** The key to send the server: `YAPPR_API_KEY` (blank counts as unset), then `api_key` in `config.toml`. */
export const resolveApiKey = (
  env: string | undefined,
  file: ConfigFile,
): string | undefined => env?.trim() || file.apiKey;

/** Plex token: `YAPPR_PLEX_TOKEN`, then `PLEX_TOKEN`, then `[plex] token` in `config.toml`. */
export const resolvePlexToken = (
  env: Readonly<Record<string, string | undefined>>,
  plex?: PlexConfig,
): string | undefined =>
  env.YAPPR_PLEX_TOKEN?.trim() ||
  env.PLEX_TOKEN?.trim() ||
  plex?.token?.trim() ||
  undefined;

const BACKEND_EXTRA: Readonly<Record<string, string>> = {
  qwen3: "mlx",
  ming: "mlx",
  breeze: "mlx",
  pocket: "pocket",
  parakeet: "parakeet",
};

/** Parse a `.env` file's text into key/value pairs (comments, `export`, and quotes handled). */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = stripped.indexOf("=");
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    if (!key) continue;
    const rawVal = stripped.slice(eq + 1).trim();
    if (rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"')) {
      out[key] = rawVal
        .slice(1, -1)
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    } else if (
      rawVal.length >= 2 &&
      rawVal.startsWith("'") &&
      rawVal.endsWith("'")
    ) {
      out[key] = rawVal.slice(1, -1);
    } else {
      const hash = rawVal.search(/\s+#/);
      out[key] = (hash === -1 ? rawVal : rawVal.slice(0, hash)).trim();
    }
  }
  return out;
}

/** Read `<dir>/.env` if present; returns `{}` when missing or unreadable. */
export function readDotEnv(dir: string): Record<string, string> {
  const file = path.join(dir, ".env");
  if (!existsSync(file)) return {};
  try {
    return parseDotEnv(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/** Optional Python extras (`uv sync --extra …`) needed for the configured TTS/STT backends. */
export function requiredPythonExtras(
  env: Readonly<Record<string, string | undefined>>,
  file: ConfigFile,
  dotenv: Readonly<Record<string, string | undefined>> = {},
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string[] {
  const tts = (
    env.YAPPR_TTS_BACKEND?.trim() ||
    dotenv.YAPPR_TTS_BACKEND?.trim() ||
    file.ttsBackend
  )?.toLowerCase();
  const stt = (
    env.YAPPR_STT_BACKEND?.trim() ||
    dotenv.YAPPR_STT_BACKEND?.trim() ||
    file.sttBackend
  )?.toLowerCase();
  const breezeUrl = (
    env.YAPPR_BREEZE_URL ??
    dotenv.YAPPR_BREEZE_URL ??
    file.breezeUrl
  )?.trim();
  const extras = new Set<string>();
  if (tts === "qwen3") {
    extras.add(platform === "darwin" && arch === "arm64" ? "mlx" : "qwen3");
  } else if (tts && BACKEND_EXTRA[tts] && !(tts === "breeze" && breezeUrl)) {
    extras.add(BACKEND_EXTRA[tts]);
  }
  if (stt && BACKEND_EXTRA[stt]) extras.add(BACKEND_EXTRA[stt]);
  return [...extras];
}
