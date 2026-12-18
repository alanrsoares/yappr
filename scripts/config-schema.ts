#!/usr/bin/env bun
/**
 * Regenerate config.schema.json (`bun run config:schema`) for editor autocomplete
 * in ~/.config/yappr/config.toml. Server keys come from python/config.py
 * `Settings`; the `[cli]` table comes from `CliConfigSchema`.
 */
import { $ } from "bun";

import { cliJsonSchema, plexJsonSchema } from "../packages/sdk/src/config.ts";

const py =
  "import json; from config import Settings; print(json.dumps(Settings.model_json_schema()))";
const server = (await $`uv --project python run python -c ${py}`
  .env({ ...process.env, PYTHONPATH: "python" })
  .json()) as { properties: Record<string, unknown> };

// `test` is the server's internal test-mode switch, not a user setting.
const { test: _, ...serverProperties } = server.properties;

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "yappr config.toml",
  type: "object",
  additionalProperties: false,
  properties: {
    ...serverProperties,
    cli: cliJsonSchema(),
    plex: plexJsonSchema(),
  },
};

await Bun.write("config.schema.json", `${JSON.stringify(schema, null, 2)}\n`);
await $`bunx biome format --write config.schema.json`.quiet();
console.log("config.schema.json exported.");
