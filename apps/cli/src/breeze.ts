import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as p from "@clack/prompts";
import { userHomeDir } from "@yappr/sdk/paths";
import { type EngineSettings, isLoopback } from "@yappr/sdk/server-settings";
import { dim } from "./paint.js";

/** Where a Breeze server on this machine listens. */
export interface BreezeAddress {
  readonly url: string;
  readonly host: string;
  readonly port: string;
}

/** The address in a `breeze_url`, or null when yappr cannot run it: another machine, or not plain http. */
export function localBreezeAddress(url: string): BreezeAddress | null {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== "http:" || !isLoopback(parsed.hostname)) return null;
  return {
    url,
    host: parsed.hostname.replace(/^\[|\]$/g, ""),
    port: parsed.port || "80",
  };
}

/** Where the settings want a Breeze server on this machine, or null when they want none. */
export const wantedBreeze = ({ ttsBackend, breezeUrl }: EngineSettings) =>
  ttsBackend === "breeze" && breezeUrl ? localBreezeAddress(breezeUrl) : null;

const run = (cmd: readonly string[], cwd?: string) =>
  Bun.spawnSync([...cmd], { cwd, stdout: "inherit", stderr: "inherit" })
    .exitCode === 0;

/** The upstream `breezeblue-ai/breeze-tts` PyTorch server, installed in `dir`. */
export function localBreeze(
  dir = path.join(userHomeDir(), ".yappr", "breeze-tts"),
) {
  const python = path.join(dir, ".venv", "bin", "python");
  // Written last: an interrupted install has the interpreter but not this file.
  const marker = path.join(dir, ".venv", ".yappr-installed");
  const isInstalled = () => existsSync(python) && existsSync(marker);

  /** Clone the server and install its dependencies. Repairs an install that stopped half-way. */
  function install(): boolean {
    if (isInstalled()) {
      p.log.info(`Breeze server already installed at ${dim(dir)}`);
      return true;
    }
    mkdirSync(path.dirname(dir), { recursive: true });
    if (!existsSync(dir)) {
      p.log.step(`Cloning breezeblue-ai/breeze-tts → ${dir}`);
      const repo = "https://github.com/breezeblue-ai/breeze-tts.git";
      if (!run(["git", "clone", repo, dir])) {
        p.log.error("Failed to clone breezeblue-ai/breeze-tts.");
        return false;
      }
    }
    p.log.step("Creating uv venv and installing Breeze dependencies");
    if (!run(["uv", "venv", "--allow-existing", "--python", "3.12"], dir)) {
      p.log.error("Failed to create Breeze venv.");
      return false;
    }
    const deps = ["--python", python, "-r", "requirements.txt"];
    if (!run(["uv", "pip", "install", ...deps], dir)) {
      p.log.error("Failed to install Breeze dependencies.");
      return false;
    }
    writeFileSync(marker, "");
    return true;
  }

  /** The command that starts the server; run it in `dir`. */
  const command = ({ host, port }: BreezeAddress): readonly string[] => [
    python,
    "-m",
    "breeze_infer.api",
    "BreezeBlue/breeze-tts-2",
    "--host",
    host,
    "--port",
    port,
    // Keep decode/depth/codec/encoder acceleration without frozen prefill
    // CUDA graphs, which fail on longer design/clone prompts (e.g. bucket 384).
    "--fast-text-encoder",
    "--fast-backbone-decode",
    "--fast-depth-decoder",
    "--fast-codec",
  ];

  return { dir, isInstalled, install, command };
}

export type LocalBreeze = ReturnType<typeof localBreeze>;
