import { readFileSync } from "node:fs";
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

export const ServerUrlSchema = z.url({ protocol: /^https?$/ });
export const PortSchema = z.coerce.number().int().min(1).max(65_535);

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
      "Yappr server URL (default http://localhost:<port>). YAPPR_SERVER_URL overrides it.",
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

const ConfigFileSchema = z.object({
  cli: CliConfigSchema.default({}),
  // The server's key, shared so a CLI on the same machine can send it.
  api_key: z.string().optional(),
  host: z.string().optional(),
  port: z.unknown().optional(),
  tts_backend: z.string().optional(),
  stt_backend: z.string().optional(),
  stt_diarize: z.boolean().optional(),
  breeze_url: z.string().optional(),
});

/** What the CLI reads from `config.toml`: its `[cli]` table and shared server keys. */
export interface ConfigFile {
  cli: CliConfig;
  apiKey?: string;
  host?: string;
  /** As written: `serverSettings` checks it, because `YAPPR_PORT` can replace it. */
  port?: unknown;
  ttsBackend?: string;
  sttBackend?: string;
  sttDiarize?: boolean;
  breezeUrl?: string;
}

/** `config.toml` or `.env` exists but cannot be read, or `config.toml` has bad values. */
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
        ...(apiKey ? { apiKey } : {}),
        ...(host ? { host } : {}),
        ...(parsed.data.port === undefined ? {} : { port: parsed.data.port }),
        ...(ttsBackend ? { ttsBackend } : {}),
        ...(sttBackend ? { sttBackend } : {}),
        ...(parsed.data.stt_diarize ? { sttDiarize: true } : {}),
        ...(breezeUrl ? { breezeUrl } : {}),
      };
    },
    (cause) => {
      const e = tagError("ConfigFileError")(cause);
      return { ...e, message: `Invalid ${file}: ${e.message}` };
    },
  );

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

/** No `.env`, or a folder with that name: the server starts without one too. */
const NO_DOTENV = new Set<unknown>(["ENOENT", "EISDIR"]);

/** Read `<dir>/.env`. A missing file gives `{}`; one that cannot be read is an error. */
export function readDotEnv(
  dir: string,
): Result<Record<string, string>, ConfigFileError> {
  const file = path.join(dir, ".env");
  try {
    return ok(parseDotEnv(readFileSync(file, "utf8")));
  } catch (cause) {
    if (NO_DOTENV.has((cause as NodeJS.ErrnoException).code)) return ok({});
    const e = tagError("ConfigFileError")(cause);
    return err({ ...e, message: `Cannot read ${file}: ${e.message}` });
  }
}
