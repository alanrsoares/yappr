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

const ConfigFileSchema = z.object({ cli: CliConfigSchema.default({}) });

/** The config file exists but is not valid TOML or has bad `[cli]` values. */
export type ConfigFileError = TaggedError<"ConfigFileError">;

export const configFilePath = (): string =>
  path.join(configDir(), "config.toml");

/** Read the `[cli]` table of `config.toml`. A missing file gives `{}`. */
export const loadCliConfig = (
  file: string = configFilePath(),
): ResultAsync<CliConfig, ConfigFileError> =>
  tryAsync(
    async () => {
      const f = Bun.file(file);
      if (!(await f.exists())) return {};
      const parsed = ConfigFileSchema.safeParse(Bun.TOML.parse(await f.text()));
      if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
      return parsed.data.cli;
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
