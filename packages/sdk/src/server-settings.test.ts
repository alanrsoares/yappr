import { describe, expect, it } from "bun:test";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isErr, isOk } from "@onrails/result";
import {
  isLoopback,
  loadEngineSettings,
  loadServerSettings,
  requiredPythonExtras,
  serverSettings,
} from "./server-settings.js";
import { DEFAULT_SERVER_URL } from "./speech.js";

const dir = await mkdtemp(path.join(tmpdir(), "yappr-settings-"));

describe("serverSettings", () => {
  const cli = { server: "http://gpu-box:8000" };

  it.each([
    [
      "the shell first",
      "http://a:1",
      "http://b:2",
      { cli, port: 9000 },
      "http://a:1",
    ],
    ["then .env", "  ", "http://b:2", { cli }, "http://b:2"],
    [
      "then [cli] server",
      undefined,
      undefined,
      { cli, port: 9000 },
      cli.server,
    ],
    [
      "then the server's own port",
      undefined,
      undefined,
      { cli: {}, port: 9000 },
      "http://localhost:9000",
    ],
    ["then the default", undefined, undefined, { cli: {} }, DEFAULT_SERVER_URL],
  ])("takes the URL from %s", (_, shell, dotenv, file, expected) => {
    const r = serverSettings(
      file,
      { YAPPR_SERVER_URL: shell },
      { YAPPR_SERVER_URL: dotenv },
    );
    expect(isOk(r) && r.value.url).toBe(expected);
  });

  it("reads YAPPR_PORT over the port in config.toml", () => {
    const r = serverSettings(
      { cli: {}, port: 9000 },
      {},
      { YAPPR_PORT: "9100" },
    );
    expect(isOk(r) && r.value.url).toBe("http://localhost:9100");
  });

  it.each([
    ["127.0.0.1", "http://localhost:9000"],
    ["0.0.0.0", "http://localhost:9000"],
    ["::", "http://localhost:9000"],
    ["192.168.1.20", "http://192.168.1.20:9000"],
    ["fd00::1", "http://[fd00::1]:9000"],
  ])(
    "finds this machine's server on host %s, also when clients use another",
    (host, expected) => {
      const r = serverSettings(
        { cli, host, port: 9000 },
        {},
        { YAPPR_SERVER_URL: "http://b:2" },
      );
      expect(isOk(r) && r.value.localUrl).toBe(expected);
    },
  );

  it("rejects a bad port in config.toml, unless YAPPR_PORT replaces it", () => {
    const file = { cli: {}, port: "broken" };
    const bad = serverSettings(file, {}, {});
    expect(isErr(bad) && bad.error.message).toBe(
      'port in config.toml must be a port number, got "broken".',
    );
    const replaced = serverSettings(file, { YAPPR_PORT: "9000" }, {});
    expect(isOk(replaced) && replaced.value.url).toBe("http://localhost:9000");
  });

  it("takes the key from the shell, then .env, then config.toml", () => {
    const key = (shell?: string, dotenv?: string) => {
      const r = serverSettings(
        { cli: {}, apiKey: "file" },
        { YAPPR_API_KEY: shell },
        { YAPPR_API_KEY: dotenv },
      );
      return isOk(r) && r.value.apiKey;
    };
    expect([key("shell", "env"), key(" ", "env"), key()]).toEqual([
      "shell",
      "env",
      "file",
    ]);
  });

  it.each([
    ["YAPPR_SERVER_URL", "mac-mini:8000"],
    ["YAPPR_SERVER_URL", "ftp://box"],
    ["YAPPR_PORT", "http"],
    ["YAPPR_PORT", "0"],
  ])("rejects %s=%s and names it", (setting, value) => {
    const r = serverSettings({ cli }, { [setting]: value }, {});
    expect(isErr(r) && r.error.setting).toBe(setting);
    expect(isErr(r) && r.error.message).toContain(`got "${value}"`);
  });
});

describe("loadServerSettings", () => {
  it("joins the checkout's .env with config.toml", async () => {
    const file = path.join(dir, "config.toml");
    await Bun.write(file, 'tts_backend = "qwen3"\nhost = "0.0.0.0"\n');
    await Bun.write(path.join(dir, ".env"), "YAPPR_TTS_BACKEND=Breeze\n");
    const r = await loadServerSettings({ env: {}, repo: dir, file });
    expect(isOk(r) && r.value).toMatchObject({
      ttsBackend: "breeze",
      host: "0.0.0.0",
    });
  });

  it("is an error, not the default server, when config.toml is broken", async () => {
    const file = path.join(dir, "broken.toml");
    await Bun.write(file, "[cli\n");
    const r = await loadServerSettings({ env: {}, repo: dir, file });
    expect(isErr(r) && r.error.kind).toBe("ConfigFileError");
  });

  it("is an error, not the default server, when .env cannot be read", async () => {
    const repo = await mkdtemp(path.join(dir, "locked-"));
    const dotenv = path.join(repo, ".env");
    await Bun.write(dotenv, "YAPPR_PORT=9000\n");
    await chmod(dotenv, 0o000);
    const file = path.join(repo, "missing.toml");
    const r = await loadServerSettings({ env: {}, repo, file });
    expect(isErr(r) && r.error.message).toStartWith(`Cannot read ${dotenv}:`);
  });
});

it("loads the engines although a client setting is bad", async () => {
  const repo = await mkdtemp(path.join(dir, "engines-"));
  const file = path.join(repo, "config.toml");
  await Bun.write(file, 'tts_backend = "breeze"\n');
  await Bun.write(
    path.join(repo, ".env"),
    "YAPPR_SERVER_URL=gpu:1\nYAPPR_BREEZE_URL=http://127.0.0.1:7860\n",
  );
  const options = { env: {}, repo, file };
  expect(isErr(await loadServerSettings(options))).toBe(true);
  const engines = await loadEngineSettings(options);
  expect(isOk(engines) && engines.value).toMatchObject({
    ttsBackend: "breeze",
    breezeUrl: "http://127.0.0.1:7860",
  });
});

it.each([
  ["localhost", true],
  ["127.0.0.1", true],
  ["::1", true],
  ["[::1]", true],
  ["0.0.0.0", false],
  ["gpu-box", false],
])("isLoopback(%s) is %p", (host, expected) => {
  expect(isLoopback(host)).toBe(expected);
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
      "speaker labels from config",
      {},
      { cli: {}, sttDiarize: true },
      {},
      ["diarize"],
    ],
    [
      "env turns speaker labels off",
      { YAPPR_STT_DIARIZE: "0" },
      { cli: {}, sttDiarize: true },
      { YAPPR_STT_DIARIZE: "1" },
      [],
    ],
    [
      "dotenv turns speaker labels on",
      {},
      { cli: {} },
      { YAPPR_STT_DIARIZE: "true" },
      ["diarize"],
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
    const settings = serverSettings(file, env, dotenv);
    expect(isOk(settings) && requiredPythonExtras(settings.value)).toEqual(
      expected,
    );
  });

  it("picks mlx for qwen3 on Apple Silicon and qwen3 elsewhere", () => {
    const cfg = { ttsBackend: "qwen3", sttDiarize: false };
    expect(requiredPythonExtras(cfg, "darwin", "arm64")).toEqual(["mlx"]);
    expect(requiredPythonExtras(cfg, "linux", "x64")).toEqual(["qwen3"]);
  });
});
