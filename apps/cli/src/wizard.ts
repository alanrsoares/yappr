import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as p from "@clack/prompts";
import { isErr } from "@onrails/result";
import { configFilePath, loadConfig } from "@yappr/sdk/config";
import { dim } from "./paint.js";

export type TtsBackend = "kokoro" | "qwen3" | "breeze" | "pocket" | "ming";
export type SttBackend = "whisper" | "parakeet";

export interface BackendSelection {
  readonly ttsBackend: TtsBackend;
  readonly qwen3Model?: string;
  readonly breezeModel?: string;
  readonly breezeUrl?: string | null;
  readonly sttBackend: SttBackend;
  readonly whisperModel?: string;
  readonly sttDevice?: string;
}

export interface PlatformInfo {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly hasNvidiaGpu: boolean;
}

export const isAppleSilicon = (info: Pick<PlatformInfo, "platform" | "arch">) =>
  info.platform === "darwin" && info.arch === "arm64";

export function detectPlatform(): PlatformInfo {
  const hasNvidiaGpu =
    process.platform !== "darwin" && Boolean(Bun.which("nvidia-smi"));
  return {
    platform: process.platform,
    arch: process.arch,
    hasNvidiaGpu,
  };
}

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly hint: string;
}

export function ttsOptions(info: PlatformInfo): SelectOption<TtsBackend>[] {
  const mlx = isAppleSilicon(info);
  const options: SelectOption<TtsBackend>[] = [
    {
      value: "kokoro",
      label: "Kokoro",
      hint: "default · fast, ~330 MB, 50+ preset voices",
    },
    {
      value: "qwen3",
      label: "Qwen3-TTS",
      hint: mlx
        ? "voice cloning or presets via MLX (Apple Silicon)"
        : info.hasNvidiaGpu
          ? "voice cloning or presets via PyTorch/CUDA"
          : "voice cloning or presets via PyTorch (CPU)",
    },
    {
      value: "breeze",
      label: "Breeze TTS 2",
      hint: mlx
        ? "3.5B voice design & cloning via MLX or HTTP (non-commercial)"
        : "3.5B voice design & cloning via local/remote CUDA server (non-commercial)",
    },
    {
      value: "pocket",
      label: "Kyutai Pocket TTS",
      hint: "CPU · 27 preset voices, optional gated cloning",
    },
  ];
  if (mlx) {
    options.push({
      value: "ming",
      label: "Ming-3.0-tts",
      hint: "0.5B · 44.1 kHz, 5 English voices + cloning via MLX",
    });
  }
  return options;
}

export function qwen3ModelOptions(info: PlatformInfo): SelectOption<string>[] {
  if (isAppleSilicon(info)) {
    return [
      {
        value: "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16",
        label: "1.7B Base (default)",
        hint: "~4.5 GB · best quality, voice cloning",
      },
      {
        value: "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16",
        label: "0.6B Base",
        hint: "~2.4 GB · faster than real time, voice cloning",
      },
      {
        value: "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16",
        label: "1.7B CustomVoice",
        hint: "~4.5 GB · preset speakers (Ryan, Aiden, …) + style instruct",
      },
      {
        value: "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16",
        label: "0.6B CustomVoice",
        hint: "~2.4 GB · faster, preset speakers",
      },
    ];
  }
  return [
    {
      value: "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
      label: "1.7B Base (default)",
      hint: "~3.9 GB · best quality, voice cloning",
    },
    {
      value: "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
      label: "0.6B Base",
      hint: "~1.9 GB · smaller & faster, voice cloning",
    },
    {
      value: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
      label: "1.7B CustomVoice",
      hint: "~3.9 GB · preset speakers (ryan, serena, aiden, …) + style instruct",
    },
    {
      value: "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice",
      label: "0.6B CustomVoice",
      hint: "~1.9 GB · smaller & faster, preset speakers",
    },
  ];
}

export function sttOptions(info: PlatformInfo): SelectOption<SttBackend>[] {
  return [
    {
      value: "whisper",
      label: "Whisper (faster-whisper)",
      hint: isAppleSilicon(info)
        ? "default · ~480 MB small.en, CPU or Metal (mps)"
        : info.hasNvidiaGpu
          ? "default · ~480 MB small.en, CUDA or CPU"
          : "default · ~480 MB small.en, CPU",
    },
    {
      value: "parakeet",
      label: "Parakeet TDT 0.6B v3",
      hint: isAppleSilicon(info)
        ? "25 European languages via parakeet-mlx (WAV/FLAC/OGG)"
        : "25 European languages via onnx-asr CPU (WAV/FLAC/OGG)",
    },
  ];
}

export function isLocalhostUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function parseLocalHttpEndpoint(
  url: string,
): { url: string; host: string; port: string } | null {
  if (!isLocalhostUrl(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:") return null;
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    return {
      url,
      host,
      port: parsed.port || "80",
    };
  } catch {
    return null;
  }
}

const tomlString = (value: string): string => JSON.stringify(value);

/**
 * Scan TOML lines tracking multiline string boundaries (`"""` / `'''`).
 * Returns whether each line begins inside a multiline string and the index
 * of the first real `[table]` header (or `-1` if none).
 */
function scanTopLevelToml(lines: readonly string[]): {
  firstTableIdx: number;
  inMultilineAtStart: boolean[];
} {
  let delim: '"""' | "'''" | null = null;
  const inMultilineAtStart: boolean[] = [];
  let firstTableIdx = -1;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? "";
    const startsInMultiline = delim !== null;
    inMultilineAtStart.push(startsInMultiline);

    if (!startsInMultiline && /^\s*\[/.test(line)) {
      firstTableIdx = idx;
      break;
    }

    let i = 0;
    while (i < line.length) {
      if (delim === '"""') {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line.startsWith('"""', i)) {
          delim = null;
          i += 3;
          continue;
        }
        i += 1;
      } else if (delim === "'''") {
        if (line.startsWith("'''", i)) {
          delim = null;
          i += 3;
          continue;
        }
        i += 1;
      } else {
        const ch = line[i];
        if (ch === "#") break;
        if (line.startsWith('"""', i)) {
          delim = '"""';
          i += 3;
          continue;
        }
        if (line.startsWith("'''", i)) {
          delim = "'''";
          i += 3;
          continue;
        }
        if (ch === '"') {
          i += 1;
          while (i < line.length) {
            if (line[i] === "\\") {
              i += 2;
              continue;
            }
            if (line[i] === '"') {
              i += 1;
              break;
            }
            i += 1;
          }
          continue;
        }
        if (ch === "'") {
          i += 1;
          while (i < line.length && line[i] !== "'") i += 1;
          i += 1;
          continue;
        }
        i += 1;
      }
    }
  }

  return { firstTableIdx, inMultilineAtStart };
}

/** Extract a trailing `# ...` comment (with its leading whitespace) from a single-line TOML assignment. */
function extractTrailingComment(line: string): string {
  const eq = line.indexOf("=");
  if (eq === -1) return "";
  let i = eq + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "#") {
      let start = i;
      while (
        start > eq + 1 &&
        (line[start - 1] === " " || line[start - 1] === "\t")
      ) {
        start -= 1;
      }
      return line.slice(start);
    }
    if (ch === '"') {
      i += 1;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < line.length && line[i] !== "'") i += 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return "";
}

/**
 * Update top-level backend keys in a `config.toml` string without clobbering
 * unrelated keys, comments, or `[table]` sections (like `[cli]` or `[breeze_voices]`).
 * Passing `null` removes the key if present.
 */
export function updateConfigToml(
  existing: string,
  updates: Readonly<Record<string, string | null | undefined>>,
): string {
  const lines = existing ? existing.split(/\r?\n/) : [];
  // Locate the start of the first real `[table]` header so top-level keys always stay above it.
  const { firstTableIdx, inMultilineAtStart } = scanTopLevelToml(lines);
  const topEnd = firstTableIdx === -1 ? lines.length : firstTableIdx;
  const topLines = lines.slice(0, topEnd);
  const topInMultiline = inMultilineAtStart.slice(0, topEnd);
  const restLines = lines.slice(topEnd);

  const entries = Object.entries(updates).filter(
    (e): e is [string, string | null] => e[1] !== undefined,
  );

  for (const [key, value] of entries) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const keyRe = new RegExp(
      `^\\s*(?:${escapedKey}|"${escapedKey}"|'${escapedKey}')\\s*=`,
    );
    const idx = topLines.findIndex(
      (l, i) => !topInMultiline[i] && keyRe.test(l),
    );
    if (idx !== -1) {
      // Find how many lines this assignment spans (in case its old value was multiline).
      let endIdx = idx + 1;
      while (endIdx < topLines.length && topInMultiline[endIdx]) {
        endIdx += 1;
      }
      if (value === null) {
        topLines.splice(idx, endIdx - idx);
        topInMultiline.splice(idx, endIdx - idx);
        continue;
      }
      const trailingComment =
        endIdx === idx + 1 ? extractTrailingComment(topLines[idx] ?? "") : "";
      const rendered = `${key} = ${tomlString(value)}${trailingComment}`;
      topLines.splice(idx, endIdx - idx, rendered);
      topInMultiline.splice(idx, endIdx - idx, false);
    } else if (value !== null) {
      const rendered = `${key} = ${tomlString(value)}`;
      // Insert before trailing blank lines in the top-level section.
      let insertAt = topLines.length;
      while (insertAt > 0 && topLines[insertAt - 1]?.trim() === "") {
        insertAt -= 1;
      }
      topLines.splice(insertAt, 0, rendered);
      topInMultiline.splice(insertAt, 0, false);
    }
  }

  // Ensure a blank line separates top-level keys from the first `[table]`.
  if (
    restLines.length > 0 &&
    topLines.length > 0 &&
    topLines[topLines.length - 1]?.trim() !== ""
  ) {
    topLines.push("");
  }

  const combined = [...topLines, ...restLines].join("\n").replace(/\n*$/, "\n");
  return combined;
}

export function selectionToTomlUpdates(
  sel: BackendSelection,
): Record<string, string | null | undefined> {
  return {
    tts_backend: sel.ttsBackend,
    qwen3_model: sel.ttsBackend === "qwen3" ? sel.qwen3Model : undefined,
    breeze_model: sel.ttsBackend === "breeze" ? sel.breezeModel : undefined,
    breeze_url: sel.ttsBackend === "breeze" ? sel.breezeUrl : undefined,
    stt_backend: sel.sttBackend,
    whisper_model: sel.sttBackend === "whisper" ? sel.whisperModel : undefined,
    stt_device: sel.sttBackend === "whisper" ? sel.sttDevice : undefined,
  };
}

const BREEZE_INSTALLED_MARKER = ".yappr-installed";

export const breezeVenvPython = (targetDir: string) =>
  path.join(targetDir, ".venv", "bin", "python");

const breezeInstalledMarker = (targetDir: string) =>
  path.join(targetDir, ".venv", BREEZE_INSTALLED_MARKER);

/** True only when the Breeze venv exists and dependency installation completed. */
export const isLocalBreezeInstalled = (targetDir: string) =>
  existsSync(breezeVenvPython(targetDir)) &&
  existsSync(breezeInstalledMarker(targetDir));

/** Clone and install the upstream `breezeblue-ai/breeze-tts` PyTorch server into `targetDir`. */
function setupLocalBreezeServer(targetDir: string): boolean {
  const venvPython = breezeVenvPython(targetDir);
  if (isLocalBreezeInstalled(targetDir)) {
    p.log.info(`Breeze server already installed at ${dim(targetDir)}`);
    return true;
  }
  mkdirSync(path.dirname(targetDir), { recursive: true });
  if (!existsSync(targetDir)) {
    p.log.step(`Cloning breezeblue-ai/breeze-tts → ${targetDir}`);
    const clone = Bun.spawnSync(
      [
        "git",
        "clone",
        "https://github.com/breezeblue-ai/breeze-tts.git",
        targetDir,
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    if (clone.exitCode !== 0) {
      p.log.error("Failed to clone breezeblue-ai/breeze-tts.");
      return false;
    }
  }
  p.log.step(`Creating uv venv and installing Breeze dependencies`);
  const venv = Bun.spawnSync(["uv", "venv", "--python", "3.12"], {
    cwd: targetDir,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (venv.exitCode !== 0) {
    p.log.error("Failed to create Breeze venv.");
    return false;
  }
  const install = Bun.spawnSync(
    ["uv", "pip", "install", "--python", venvPython, "-r", "requirements.txt"],
    {
      cwd: targetDir,
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  if (install.exitCode !== 0) {
    p.log.error("Failed to install Breeze dependencies.");
    return false;
  }
  writeFileSync(breezeInstalledMarker(targetDir), "");
  return true;
}

/**
 * Interactive wizard to choose TTS and STT backends and persist them to
 * `~/.config/yappr/config.toml`. Returns `true` if saved, `false` if cancelled.
 */
export async function runBackendWizard(
  breezeDir: string,
  info: PlatformInfo = detectPlatform(),
  cfgPath: string = configFilePath(),
): Promise<boolean> {
  const existing = await loadConfig(cfgPath);
  const current = isErr(existing) ? { cli: {} } : existing.value;

  const ttsChoice = await p.select<TtsBackend>({
    message: "Choose your TTS backend",
    initialValue: (current.ttsBackend as TtsBackend | undefined) ?? "kokoro",
    options: ttsOptions(info),
  });
  if (p.isCancel(ttsChoice)) {
    p.cancel("Cancelled.");
    return false;
  }

  let qwen3Model: string | undefined;
  let breezeModel: string | undefined;
  let breezeUrl: string | null | undefined;
  let installedLocalBreeze = false;

  if (ttsChoice === "qwen3") {
    const model = await p.select<string>({
      message: "Choose a Qwen3-TTS checkpoint",
      options: qwen3ModelOptions(info),
    });
    if (p.isCancel(model)) {
      p.cancel("Cancelled.");
      return false;
    }
    qwen3Model = model;
  }

  if (ttsChoice === "breeze") {
    const mlx = isAppleSilicon(info);
    let mode: "mlx" | "http" = mlx ? "mlx" : "http";
    if (mlx) {
      const picked = await p.select<"mlx" | "http">({
        message: "How do you want to run Breeze TTS 2?",
        options: [
          {
            value: "mlx",
            label: "Local MLX (in-process)",
            hint: "Apple Silicon via mlx-audio",
          },
          {
            value: "http",
            label: "Remote / local PyTorch HTTP server",
            hint: "connect via breeze_url (e.g. Linux/CUDA box)",
          },
        ],
      });
      if (p.isCancel(picked)) {
        p.cancel("Cancelled.");
        return false;
      }
      mode = picked;
    }

    if (mode === "mlx") {
      const model = await p.select<string>({
        message: "Choose a Breeze MLX checkpoint",
        options: [
          {
            value: "mlx-community/Breeze-TTS-2-mlx",
            label: "bf16 (default)",
            hint: "~7.6 GB · best quality (32 GB+ RAM recommended)",
          },
          {
            value: "mlx-community/Breeze-TTS-2-mlx-8bit",
            label: "8-bit",
            hint: "~4.6 GB · balanced quality and speed",
          },
          {
            value: "mlx-community/Breeze-TTS-2-mlx-4bit",
            label: "4-bit",
            hint: "~3.0 GB · smallest & fastest",
          },
        ],
      });
      if (p.isCancel(model)) {
        p.cancel("Cancelled.");
        return false;
      }
      breezeModel = model;
      breezeUrl = null;
    } else {
      const urlInput = await p.text({
        message: "Breeze PyTorch server URL (breeze_url)",
        initialValue: current.breezeUrl ?? "http://127.0.0.1:7860",
        validate: (v) => {
          try {
            const parsed = new URL((v ?? "").trim());
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
              return "Must be an http:// or https:// URL";
            }
          } catch {
            return "Enter a valid URL (e.g. http://127.0.0.1:7860)";
          }
          return undefined;
        },
      });
      if (p.isCancel(urlInput)) {
        p.cancel("Cancelled.");
        return false;
      }
      breezeUrl = urlInput.trim();

      if (
        parseLocalHttpEndpoint(breezeUrl) !== null &&
        !isLocalBreezeInstalled(breezeDir)
      ) {
        const installLocal = await p.confirm({
          message: `Clone and set up breezeblue-ai/breeze-tts in ${breezeDir}?`,
          initialValue: true,
        });
        if (p.isCancel(installLocal)) {
          p.cancel("Cancelled.");
          return false;
        }
        if (installLocal) {
          installedLocalBreeze = setupLocalBreezeServer(breezeDir);
        }
      }
    }
  }

  const sttChoice = await p.select<SttBackend>({
    message: "Choose your STT backend",
    initialValue: (current.sttBackend as SttBackend | undefined) ?? "whisper",
    options: sttOptions(info),
  });
  if (p.isCancel(sttChoice)) {
    p.cancel("Cancelled.");
    return false;
  }

  let whisperModel: string | undefined;
  let sttDevice: string | undefined;

  if (sttChoice === "whisper") {
    const model = await p.select<string>({
      message: "Choose a Whisper model",
      options: [
        {
          value: "small.en",
          label: "small.en (default)",
          hint: "~480 MB · accurate, avoids short-clip hallucinations",
        },
        {
          value: "base.en",
          label: "base.en",
          hint: "~150 MB · lighter & faster",
        },
        {
          value: "distil-small.en",
          label: "distil-small.en",
          hint: "~350 MB · distilled English model",
        },
        {
          value: "medium.en",
          label: "medium.en",
          hint: "~1.5 GB · higher accuracy",
        },
        {
          value: "large-v3-turbo",
          label: "large-v3-turbo",
          hint: "~1.6 GB · multilingual, best quality",
        },
      ],
    });
    if (p.isCancel(model)) {
      p.cancel("Cancelled.");
      return false;
    }
    whisperModel = model;

    if (isAppleSilicon(info)) {
      const dev = await p.select<string>({
        message: "Whisper compute device",
        options: [
          {
            value: "mps",
            label: "mps (Apple Metal)",
            hint: "~3x faster on Apple Silicon",
          },
          { value: "cpu", label: "cpu", hint: "default · int8 on CPU" },
        ],
      });
      if (p.isCancel(dev)) {
        p.cancel("Cancelled.");
        return false;
      }
      sttDevice = dev;
    } else if (info.hasNvidiaGpu) {
      const dev = await p.select<string>({
        message: "Whisper compute device",
        options: [
          { value: "cuda", label: "cuda (NVIDIA GPU)", hint: "fastest" },
          { value: "cpu", label: "cpu", hint: "default · int8 on CPU" },
        ],
      });
      if (p.isCancel(dev)) {
        p.cancel("Cancelled.");
        return false;
      }
      sttDevice = dev;
    } else {
      sttDevice = "cpu";
    }
  }

  const selection: BackendSelection = {
    ttsBackend: ttsChoice,
    qwen3Model,
    breezeModel,
    breezeUrl,
    sttBackend: sttChoice,
    whisperModel,
    sttDevice,
  };

  const existingText = existsSync(cfgPath)
    ? await Bun.file(cfgPath).text()
    : "";
  const updated = updateConfigToml(
    existingText,
    selectionToTomlUpdates(selection),
  );
  mkdirSync(path.dirname(cfgPath), { recursive: true });
  await Bun.write(cfgPath, updated);
  p.log.success(`Saved backend settings to ${cfgPath}`);

  const localBreeze =
    ttsChoice === "breeze" && breezeUrl
      ? parseLocalHttpEndpoint(breezeUrl)
      : null;
  if (localBreeze) {
    const startCmd = `cd ${breezeDir} && .venv/bin/python -m breeze_infer.api BreezeBlue/breeze-tts-2 --host ${localBreeze.host} --port ${localBreeze.port} --fast-text-encoder --fast-backbone-decode --fast-depth-decoder --fast-codec`;
    p.note(
      `Start the Breeze server before \`yappr serve\`:\n\n${startCmd}`,
      installedLocalBreeze ? "Breeze server ready" : "Breeze server",
    );
  }

  return true;
}
