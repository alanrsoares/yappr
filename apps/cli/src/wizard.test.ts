import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  breezeVenvPython,
  isLocalBreezeInstalled,
  isLocalhostUrl,
  type PlatformInfo,
  parseLocalHttpEndpoint,
  qwen3ModelOptions,
  selectionToTomlUpdates,
  sttOptions,
  ttsOptions,
  updateConfigToml,
} from "./wizard.js";

const APPLE_SILICON: PlatformInfo = {
  platform: "darwin",
  arch: "arm64",
  hasNvidiaGpu: false,
};

const LINUX_CUDA: PlatformInfo = {
  platform: "linux",
  arch: "x64",
  hasNvidiaGpu: true,
};

const LINUX_CPU: PlatformInfo = {
  platform: "linux",
  arch: "x64",
  hasNvidiaGpu: false,
};

describe("ttsOptions", () => {
  it("includes ming on Apple Silicon and omits it on Linux", () => {
    expect(ttsOptions(APPLE_SILICON).map((o) => o.value)).toContain("ming");
    expect(ttsOptions(LINUX_CUDA).map((o) => o.value)).not.toContain("ming");
  });

  it("tailors qwen3 hints to the platform", () => {
    const macHint = ttsOptions(APPLE_SILICON).find(
      (o) => o.value === "qwen3",
    )?.hint;
    const cudaHint = ttsOptions(LINUX_CUDA).find(
      (o) => o.value === "qwen3",
    )?.hint;
    const cpuHint = ttsOptions(LINUX_CPU).find(
      (o) => o.value === "qwen3",
    )?.hint;
    expect(macHint).toContain("MLX");
    expect(cudaHint).toContain("CUDA");
    expect(cpuHint).toContain("CPU");
  });
});

describe("qwen3ModelOptions", () => {
  it("returns mlx-community checkpoints on Apple Silicon and Qwen checkpoints elsewhere", () => {
    expect(
      qwen3ModelOptions(APPLE_SILICON).every((o) =>
        o.value.startsWith("mlx-community/"),
      ),
    ).toBe(true);
    expect(
      qwen3ModelOptions(LINUX_CUDA).every((o) => o.value.startsWith("Qwen/")),
    ).toBe(true);
  });
});

describe("sttOptions", () => {
  it("mentions mps on Apple Silicon and CUDA on NVIDIA Linux", () => {
    expect(sttOptions(APPLE_SILICON)[0]?.hint).toContain("mps");
    expect(sttOptions(LINUX_CUDA)[0]?.hint).toContain("CUDA");
    expect(sttOptions(LINUX_CPU)[0]?.hint).toContain("CPU");
  });
});

describe("isLocalhostUrl", () => {
  it.each([
    ["http://127.0.0.1:7860", true],
    ["http://localhost:7860", true],
    ["http://[::1]:7860", true],
    ["http://gpu-box:7860", false],
    ["not-a-url", false],
  ])("%s → %s", (url, expected) => {
    expect(isLocalhostUrl(url)).toBe(expected);
  });
});

describe("updateConfigToml", () => {
  it("creates valid TOML from an empty file", () => {
    const out = updateConfigToml(
      "",
      selectionToTomlUpdates({
        ttsBackend: "breeze",
        breezeUrl: "http://127.0.0.1:7860",
        sttBackend: "whisper",
        whisperModel: "small.en",
        sttDevice: "cuda",
      }),
    );
    expect(Bun.TOML.parse(out)).toEqual({
      tts_backend: "breeze",
      breeze_url: "http://127.0.0.1:7860",
      stt_backend: "whisper",
      whisper_model: "small.en",
      stt_device: "cuda",
    });
  });

  it("updates existing keys, inserts new keys above [tables], and preserves unrelated config", () => {
    const existing = [
      "# My config",
      'api_key = "secret"',
      'tts_backend = "kokoro"',
      "",
      "[cli]",
      'voice = "narrator"',
      "",
      "[pronunciations]",
      'SQL = "sequel"',
      "",
    ].join("\n");

    const out = updateConfigToml(existing, {
      tts_backend: "qwen3",
      qwen3_model: "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
      stt_backend: "parakeet",
    });

    expect(out).toContain("# My config");
    expect(Bun.TOML.parse(out)).toEqual({
      api_key: "secret",
      tts_backend: "qwen3",
      qwen3_model: "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
      stt_backend: "parakeet",
      cli: { voice: "narrator" },
      pronunciations: { SQL: "sequel" },
    });
  });

  it("removes keys set to null", () => {
    const existing =
      'tts_backend = "breeze"\nbreeze_url = "http://127.0.0.1:7860"\n';
    const out = updateConfigToml(existing, {
      tts_backend: "breeze",
      breeze_model: "mlx-community/Breeze-TTS-2-mlx-8bit",
      breeze_url: null,
    });
    expect(Bun.TOML.parse(out)).toEqual({
      tts_backend: "breeze",
      breeze_model: "mlx-community/Breeze-TTS-2-mlx-8bit",
    });
  });

  it("ignores bracketed lines inside multiline strings when locating tables", () => {
    const existing = [
      'qwen3_instruct = """',
      "[calm]",
      "Read at an even pace.",
      '"""',
      'tts_backend = "qwen3"',
      "",
    ].join("\n");
    const out = updateConfigToml(existing, {
      tts_backend: "kokoro",
      stt_backend: "whisper",
    });
    expect(Bun.TOML.parse(out)).toEqual({
      qwen3_instruct: "[calm]\nRead at an even pace.\n",
      tts_backend: "kokoro",
      stt_backend: "whisper",
    });
  });

  it("updates quoted TOML keys instead of duplicating them", () => {
    const existing = '"tts_backend" = "kokoro"\n\'stt_backend\' = "whisper"\n';
    const out = updateConfigToml(existing, {
      tts_backend: "qwen3",
      stt_backend: "parakeet",
    });
    expect(Bun.TOML.parse(out)).toEqual({
      tts_backend: "qwen3",
      stt_backend: "parakeet",
    });
  });

  it("preserves trailing inline comments when replacing values", () => {
    const existing =
      'tts_backend = "kokoro" # low-memory choice\nbreeze_url = "http://127.0.0.1:7860#frag" # local\n';
    const out = updateConfigToml(existing, {
      tts_backend: "qwen3",
      breeze_url: "http://127.0.0.1:8000",
    });
    expect(out).toContain('tts_backend = "qwen3" # low-memory choice');
    expect(out).toContain('breeze_url = "http://127.0.0.1:8000" # local');
    expect(Bun.TOML.parse(out)).toEqual({
      tts_backend: "qwen3",
      breeze_url: "http://127.0.0.1:8000",
    });
  });
});

describe("parseLocalHttpEndpoint", () => {
  it("normalizes IPv6 bind hosts and defaults HTTP port to 80", () => {
    expect(parseLocalHttpEndpoint("http://[::1]:7860")).toEqual({
      url: "http://[::1]:7860",
      host: "::1",
      port: "7860",
    });
    expect(parseLocalHttpEndpoint("http://localhost")).toEqual({
      url: "http://localhost",
      host: "localhost",
      port: "80",
    });
  });

  it("returns null for https:// and non-localhost URLs", () => {
    expect(parseLocalHttpEndpoint("https://localhost:7860")).toBeNull();
    expect(parseLocalHttpEndpoint("http://gpu-box:7860")).toBeNull();
  });
});

describe("isLocalBreezeInstalled", () => {
  it("requires both the venv interpreter and the completion marker", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "yappr-breeze-"));
    const py = breezeVenvPython(dir);
    mkdirSync(path.dirname(py), { recursive: true });
    writeFileSync(py, "");
    expect(isLocalBreezeInstalled(dir)).toBe(false);

    writeFileSync(path.join(dir, ".venv", ".yappr-installed"), "");
    expect(isLocalBreezeInstalled(dir)).toBe(true);
  });
});
