import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isErr, isOk } from "@onrails/result";

import { cliJsonSchema, loadCliConfig } from "./config.js";

const dir = await mkdtemp(path.join(tmpdir(), "yappr-config-"));

async function write(toml: string) {
  const file = path.join(dir, `${crypto.randomUUID()}.toml`);
  await Bun.write(file, toml);
  return file;
}

describe("loadCliConfig", () => {
  it("gives {} for a missing file", async () => {
    const r = await loadCliConfig(path.join(dir, "missing.toml"));
    expect(isOk(r) && r.value).toEqual({});
  });

  it("reads the [cli] table and ignores server keys", async () => {
    const r = await loadCliConfig(
      await write(
        'tts_backend = "qwen3"\n[cli]\nvoice = "Ryan"\nspeed = 1.2\nprovider = "openrouter"\n',
      ),
    );
    expect(isOk(r) && r.value).toEqual({
      voice: "Ryan",
      speed: 1.2,
      provider: "openrouter",
    });
  });

  it.each([
    ["bad TOML", "[cli\n"],
    ["bad provider", '[cli]\nprovider = "gpt"\n'],
    ["unknown key", '[cli]\nvoce = "Ryan"\n'],
    ["bad server URL", '[cli]\nserver = "mac-mini:8000"\n'],
  ])("is an error for %s", async (_, toml) => {
    const file = await write(toml);
    const r = await loadCliConfig(file);
    expect(isErr(r) && r.error.message).toStartWith(`Invalid ${file}:`);
  });
});

it("config.schema.json matches CliConfigSchema (bun run config:schema)", async () => {
  const committed = await Bun.file(
    path.join(import.meta.dir, "../../../config.schema.json"),
  ).json();
  expect(committed.properties.cli).toEqual(cliJsonSchema());
});
