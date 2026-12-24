import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isErr, isOk } from "@onrails/result";

import {
  cliJsonSchema,
  loadConfig,
  parseDotEnv,
  readDotEnv,
} from "./config.js";

const dir = await mkdtemp(path.join(tmpdir(), "yappr-config-"));

async function write(toml: string) {
  const file = path.join(dir, `${crypto.randomUUID()}.toml`);
  await Bun.write(file, toml);
  return file;
}

describe("loadConfig", () => {
  it("gives an empty [cli] table for a missing file", async () => {
    const r = await loadConfig(path.join(dir, "missing.toml"));
    expect(isOk(r) && r.value).toEqual({ cli: {} });
  });

  it("reads the [cli] table and shared backend keys, ignoring other server keys", async () => {
    const r = await loadConfig(
      await write(
        'tts_backend = "qwen3"\nstt_backend = "parakeet"\nstt_diarize = true\n[pronunciations]\nSQL = "sequel"\n[cli]\nvoice = "Ryan"\nspeed = 1.2\nprovider = "openrouter"\n',
      ),
    );
    expect(isOk(r) && r.value).toEqual({
      cli: { voice: "Ryan", speed: 1.2, provider: "openrouter" },
      ttsBackend: "qwen3",
      sttBackend: "parakeet",
      sttDiarize: true,
    });
  });

  it("reads the server's api_key, host and port, blank as unset", async () => {
    const keyed = await loadConfig(
      await write('api_key = "s3cret"\nhost = "0.0.0.0"\nport = 9000\n'),
    );
    expect(isOk(keyed) && keyed.value).toEqual({
      cli: {},
      apiKey: "s3cret",
      host: "0.0.0.0",
      port: 9000,
    });
    const blank = await loadConfig(await write('api_key = " "\nhost = " "\n'));
    expect(isOk(blank) && blank.value).toEqual({ cli: {} });
  });

  it.each([
    ["bad TOML", "[cli\n"],
    ["bad provider", '[cli]\nprovider = "gpt"\n'],
    ["unknown key", '[cli]\nvoce = "Ryan"\n'],
    ["bad server URL", '[cli]\nserver = "mac-mini:8000"\n'],
  ])("is an error for %s", async (_, toml) => {
    const file = await write(toml);
    const r = await loadConfig(file);
    expect(isErr(r) && r.error.message).toStartWith(`Invalid ${file}:`);
  });
});

it("config.schema.json matches CliConfigSchema (bun run config:schema)", async () => {
  const committed = await Bun.file(
    path.join(import.meta.dir, "../../../config.schema.json"),
  ).json();
  expect(committed.properties.cli).toEqual(cliJsonSchema());
});

describe("parseDotEnv", () => {
  it("parses comments, export prefix, quotes, and inline comments", () => {
    const parsed = parseDotEnv(
      [
        "# comment",
        "YAPPR_TTS_BACKEND=pocket # inline comment",
        'export YAPPR_API_KEY="s3cret\\nkey"',
        "YAPPR_HOST='0.0.0.0'",
        "EMPTY=",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      YAPPR_TTS_BACKEND: "pocket",
      YAPPR_API_KEY: "s3cret\nkey",
      YAPPR_HOST: "0.0.0.0",
      EMPTY: "",
    });
  });

  it("readDotEnv returns {} without a .env file and reads existing .env", async () => {
    const read = (from: string) => {
      const r = readDotEnv(from);
      return isOk(r) && r.value;
    };
    expect(read(path.join(dir, "missing-dir"))).toEqual({});
    const venv = await mkdtemp(path.join(dir, "venv-"));
    await mkdir(path.join(venv, ".env"));
    expect(read(venv)).toEqual({});
    const sub = await mkdtemp(path.join(dir, "dotenv-"));
    await Bun.write(path.join(sub, ".env"), "YAPPR_TTS_BACKEND=pocket\n");
    expect(read(sub)).toEqual({ YAPPR_TTS_BACKEND: "pocket" });
  });
});
