import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isErr, isOk } from "@onrails/result";

import {
  cliJsonSchema,
  loadConfig,
  requiredPythonExtras,
  resolveApiKey,
  resolveServerUrl,
} from "./config.js";
import { DEFAULT_SERVER_URL } from "./speech.js";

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
        'tts_backend = "qwen3"\nstt_backend = "parakeet"\n[pronunciations]\nSQL = "sequel"\n[cli]\nvoice = "Ryan"\nspeed = 1.2\nprovider = "openrouter"\n',
      ),
    );
    expect(isOk(r) && r.value).toEqual({
      cli: { voice: "Ryan", speed: 1.2, provider: "openrouter" },
      ttsBackend: "qwen3",
      sttBackend: "parakeet",
    });
  });

  it("reads the server's api_key, blank as unset", async () => {
    const keyed = await loadConfig(await write('api_key = "s3cret"\n'));
    expect(isOk(keyed) && keyed.value).toEqual({ cli: {}, apiKey: "s3cret" });
    const blank = await loadConfig(await write('api_key = " "\n'));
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

describe("resolveApiKey", () => {
  it("prefers YAPPR_API_KEY, treating blank as unset", () => {
    const file = { cli: {}, apiKey: "from-file" };
    expect(resolveApiKey("from-env", file)).toBe("from-env");
    expect(resolveApiKey("  ", file)).toBe("from-file");
    expect(resolveApiKey(undefined, { cli: {} })).toBeUndefined();
  });
});

it("config.schema.json matches CliConfigSchema (bun run config:schema)", async () => {
  const committed = await Bun.file(
    path.join(import.meta.dir, "../../../config.schema.json"),
  ).json();
  expect(committed.properties.cli).toEqual(cliJsonSchema());
});

describe("requiredPythonExtras", () => {
  it.each([
    ["defaults", {}, { cli: {} }, []],
    ["qwen3 from config", {}, { cli: {}, ttsBackend: "qwen3" }, ["mlx"]],
    [
      "ming + parakeet",
      {},
      { cli: {}, ttsBackend: "ming", sttBackend: "parakeet" },
      ["mlx", "parakeet"],
    ],
    [
      "env overrides config",
      { YAPPR_TTS_BACKEND: "kokoro" },
      { cli: {}, ttsBackend: "qwen3" },
      [],
    ],
    [
      "pocket from env",
      { YAPPR_TTS_BACKEND: "POCKET" },
      { cli: {} },
      ["pocket"],
    ],
  ])("%s", (_, env, file, expected) => {
    expect(requiredPythonExtras(env, file)).toEqual(expected);
  });
});

describe("resolveServerUrl", () => {
  const config = { server: "http://gpu-box:8000" };

  it.each([
    ["env over config", "http://lan:9000", config, "http://lan:9000"],
    ["config when env is unset", undefined, config, config.server],
    ["config when env is blank", "  ", config, config.server],
    ["the default with neither", undefined, {}, DEFAULT_SERVER_URL],
  ])("picks %s", (_, env, cfg, expected) => {
    const r = resolveServerUrl(env, cfg);
    expect(isOk(r) && r.value).toBe(expected);
  });

  it.each([["mac-mini:8000"], ["ftp://box"], ["not a url"]])(
    "rejects YAPPR_SERVER_URL=%s",
    (env) => {
      const r = resolveServerUrl(env, config);
      expect(isErr(r) && r.error.kind).toBe("ServerUrlError");
    },
  );
});
