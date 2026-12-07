import path from "node:path";
import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, tagError } from "@yappr/lib/result";
import { z } from "zod";

import { configDir } from "./paths.js";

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
    server: z
      .url({ protocol: /^https?$/ })
      .describe(
        "Yappr server URL (default http://localhost:8000). YAPPR_SERVER_URL overrides it.",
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
