import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isErr, isOk } from "@onrails/result";

import {
  cliJsonSchema,
  loadConfig,
  parseDotEnv,
  plexJsonSchema,
  readDotEnv,
  requiredPythonExtras,
  resolveApiKey,
  resolvePlexToken,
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

  it("reads the server's api_key and host, blank as unset", async () => {
    const keyed = await loadConfig(
      await write('api_key = "s3cret"\nhost = "0.0.0.0"\n'),
    );
    expect(isOk(keyed) && keyed.value).toEqual({
      cli: {},
      apiKey: "s3cret",
      host: "0.0.0.0",
    });
    const blank = await loadConfig(await write('api_key = " "\nhost = " "\n'));
    expect(isOk(blank) && blank.value).toEqual({ cli: {} });
  });

  it("reads the [plex] table with numeric or string section_id", async () => {
    const r = await loadConfig(
      await write(
        '[plex]\nssh = "alan@nas.local"\nlibrary_path = "/mnt/audiobooks"\nurl = "http://nas.local:32400"\nsection_id = 4\n',
      ),
    );
    expect(isOk(r) && r.value.plex).toEqual({
      ssh: "alan@nas.local",
      library_path: "/mnt/audiobooks",
      url: "http://nas.local:32400",
      section_id: "4",
    });
  });

  it.each([
    ["bad TOML", "[cli\n"],
    ["bad provider", '[cli]\nprovider = "gpt"\n'],
    ["unknown key", '[cli]\nvoce = "Ryan"\n'],
    ["bad server URL", '[cli]\nserver = "mac-mini:8000"\n'],
    ["bad plex URL", '[plex]\nurl = "nas.local:32400"\n'],
    ["unknown plex key", '[plex]\nhost = "nas.local"\n'],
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

describe("resolvePlexToken", () => {
  it("prefers YAPPR_PLEX_TOKEN, then PLEX_TOKEN, then [plex] token", () => {
    const plex = { token: "from-file" };
    expect(
      resolvePlexToken(
        { YAPPR_PLEX_TOKEN: "from-yappr", PLEX_TOKEN: "from-plex" },
        plex,
      ),
    ).toBe("from-yappr");
    expect(resolvePlexToken({ PLEX_TOKEN: "from-plex" }, plex)).toBe(
      "from-plex",
    );
    expect(resolvePlexToken({}, plex)).toBe("from-file");
    expect(resolvePlexToken({}, undefined)).toBeUndefined();
  });
});

it("config.schema.json matches CliConfigSchema and PlexConfigSchema (bun run config:schema)", async () => {
  const committed = await Bun.file(
    path.join(import.meta.dir, "../../../config.schema.json"),
  ).json();
  expect(committed.properties.cli).toEqual(cliJsonSchema());
  expect(committed.properties.plex).toEqual(plexJsonSchema());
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

  it("readDotEnv returns {} for missing directory and reads existing .env", async () => {
    expect(readDotEnv(path.join(dir, "missing-dir"))).toEqual({});
    const sub = await mkdtemp(path.join(dir, "dotenv-"));
    await Bun.write(path.join(sub, ".env"), "YAPPR_TTS_BACKEND=pocket\n");
    expect(readDotEnv(sub)).toEqual({ YAPPR_TTS_BACKEND: "pocket" });
  });
});

describe("requiredPythonExtras", () => {
  it.each([
    ["defaults", {}, { cli: {} }, {}, []],
    [
      "ming + parakeet",
      {},
      { cli: {}, ttsBackend: "ming", sttBackend: "parakeet" },
      {},
      ["mlx", "parakeet"],
    ],
    [
      "env overrides config",
      { YAPPR_TTS_BACKEND: "kokoro" },
      { cli: {}, ttsBackend: "qwen3" },
      {},
      [],
    ],
    [
      "pocket from env",
      { YAPPR_TTS_BACKEND: "POCKET" },
      { cli: {} },
      {},
      ["pocket"],
    ],
    [
      "dotenv overrides config",
      {},
      { cli: {}, ttsBackend: "kokoro" },
      { YAPPR_TTS_BACKEND: "pocket" },
      ["pocket"],
    ],
    [
      "env overrides dotenv",
      { YAPPR_TTS_BACKEND: "kokoro" },
      { cli: {}, ttsBackend: "qwen3" },
      { YAPPR_TTS_BACKEND: "pocket" },
      [],
    ],
    [
      "breeze without url needs mlx",
      {},
      { cli: {}, ttsBackend: "breeze" },
      {},
      ["mlx"],
    ],
    [
      "breeze with url skips mlx",
      {},
      { cli: {}, ttsBackend: "breeze", breezeUrl: "http://127.0.0.1:7860" },
      {},
      [],
    ],
    [
      "breeze with env url skips mlx",
      { YAPPR_BREEZE_URL: "http://gpu:7860" },
      { cli: {}, ttsBackend: "breeze" },
      {},
      [],
    ],
    [
      "blank env breeze url overrides config and needs mlx",
      { YAPPR_BREEZE_URL: "  " },
      { cli: {}, ttsBackend: "breeze", breezeUrl: "http://127.0.0.1:7860" },
      {},
      ["mlx"],
    ],
    [
      "blank dotenv breeze url overrides config and needs mlx",
      {},
      { cli: {}, ttsBackend: "breeze", breezeUrl: "http://127.0.0.1:7860" },
      { YAPPR_BREEZE_URL: "" },
      ["mlx"],
    ],
  ])("%s", (_, env, file, dotenv, expected) => {
    expect(requiredPythonExtras(env, file, dotenv)).toEqual(expected);
  });

  it("picks mlx for qwen3 on Apple Silicon and qwen3 elsewhere", () => {
    const cfg = { cli: {}, ttsBackend: "qwen3" };
    expect(requiredPythonExtras({}, cfg, {}, "darwin", "arm64")).toEqual([
      "mlx",
    ]);
    expect(requiredPythonExtras({}, cfg, {}, "linux", "x64")).toEqual([
      "qwen3",
    ]);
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
