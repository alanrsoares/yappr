import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isErr } from "@onrails/result";
import { type ConfigFile, loadConfig, readDotEnv } from "@yappr/sdk/config";
import { userHomeDir } from "@yappr/sdk/paths";

/**
 * Yappr inference server as a login service:
 * - macOS: launchd LaunchAgent (`~/Library/LaunchAgents/local.yappr.plist`)
 * - Linux: systemd user unit (`~/.config/systemd/user/yappr.service`)
 *
 *   yappr service install    write the service definition and (re)start the server
 *   yappr service uninstall  stop it and remove the service
 */
export const LABEL = "local.yappr";
export const SYSTEMD_UNIT = "yappr.service";

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const str = (s: string) => `<string>${xml(s)}</string>`;

export interface AgentSpec {
  readonly uv: string;
  readonly repo: string;
  readonly path: string;
  readonly log: string;
}

export const launchAgent = ({ uv, repo, path, log }: AgentSpec) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key>
  <array>${str(uv)}${str("--project")}${str("python")}${str("run")}${str("python")}${str("python/server.py")}</array>
  <key>WorkingDirectory</key>${str(repo)}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>${str(path)}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key>${str(log)}
  <key>StandardErrorPath</key>${str(log)}
</dict>
</plist>
`;

export interface SystemdSpec {
  readonly bun: string;
  readonly repo: string;
  readonly path: string;
  readonly log: string;
}

const systemdEscapeSpecifiers = (s: string) => s.replace(/%/g, "%%");

const systemdQuote = (s: string) =>
  `"${systemdEscapeSpecifiers(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const systemdExecArg = (s: string) =>
  `"${systemdEscapeSpecifiers(s)
    .replace(/\$/g, "$$$$")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')}"`;

export const systemdUnit = ({ bun, repo, path, log }: SystemdSpec) =>
  `[Unit]
Description=Yappr TTS/STT inference server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdEscapeSpecifiers(repo)}
Environment=${systemdQuote(`PATH=${path}`)}
ExecStart=${systemdExecArg(bun)} ${systemdExecArg(join(repo, "apps/cli/src/index.ts"))} serve
Restart=on-failure
RestartSec=3
KillMode=control-group
StandardOutput=append:${systemdEscapeSpecifiers(log)}
StandardError=append:${systemdEscapeSpecifiers(log)}

[Install]
WantedBy=default.target
`;

export interface ServicePaths {
  readonly home: string;
  readonly repo: string;
  readonly plist: string;
  readonly systemd: string;
  readonly target: string;
  readonly log: string;
}

/**
 * Resolve the config directory systemd's user manager searches for user units.
 * Queries `systemctl --user show-environment` so a CLI-only `XDG_CONFIG_HOME`
 * mismatch doesn't write the unit where the user manager won't look.
 */
export function systemdUserConfigDir(
  home: string,
  cliXdgConfig: string | undefined = process.env.XDG_CONFIG_HOME,
  showEnv?: () => { readonly exitCode: number; readonly stdout: string },
): string {
  const probe =
    showEnv ??
    (() => {
      if (process.platform !== "linux" || Bun.which("systemctl") === null) {
        return { exitCode: 1, stdout: "" };
      }
      const res = Bun.spawnSync(["systemctl", "--user", "show-environment"], {
        stdout: "pipe",
        stderr: "ignore",
      });
      return {
        exitCode: res.exitCode,
        stdout: new TextDecoder().decode(res.stdout),
      };
    });

  const res = probe();
  if (res.exitCode === 0) {
    const line = res.stdout
      .split(/\r?\n/)
      .find((l) => l.startsWith("XDG_CONFIG_HOME="));
    const managerXdg = line?.slice("XDG_CONFIG_HOME=".length).trim();
    return managerXdg || join(home, ".config");
  }
  return cliXdgConfig?.trim() || join(home, ".config");
}

export function servicePaths(): ServicePaths {
  const home = userHomeDir();
  const xdgConfig = systemdUserConfigDir(home);
  return {
    home,
    repo: resolve(import.meta.dir, "../../.."),
    plist: join(home, "Library/LaunchAgents", `${LABEL}.plist`),
    systemd: join(xdgConfig, "systemd/user", SYSTEMD_UNIT),
    target: `gui/${process.getuid?.()}`,
    log: join(home, ".yappr/yappr.log"),
  };
}

/**
 * The shell's PATH without entries only one session has: `bun run`'s `node_modules/.bin`,
 * temp folders, and per-session shims that would break the service once gone.
 */
export function servicePath(path: string, home: string): string {
  const transient = (dir: string) =>
    dir.includes("/node_modules/.bin") ||
    dir.startsWith(join(home, ".claude/")) ||
    /^\/(private\/)?(tmp|var\/folders)\//.test(dir);
  return [...new Set(path.split(":"))]
    .filter((dir) => dir !== "" && !transient(dir))
    .join(":");
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * Reject installing a LaunchAgent that binds off loopback without an `api_key`
 * in `config.toml` or `<repo>/.env` (shell env vars are not inherited by launchd).
 */
export function validateServiceAuth(
  config: ConfigFile,
  dotenv: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const host = (
    dotenv.YAPPR_HOST?.trim() ||
    config.host ||
    "127.0.0.1"
  ).toLowerCase();
  const apiKey = dotenv.YAPPR_API_KEY?.trim() || config.apiKey;
  if (!LOOPBACK_HOSTS.has(host) && !apiKey) {
    return `Refusing to install LaunchAgent: host "${host}" is not loopback and no api_key is set in config.toml or .env (shell YAPPR_API_KEY is not inherited by launchd). Set api_key in ~/.config/yappr/config.toml or the repository .env first.`;
  }
  return undefined;
}

interface LaunchctlResult {
  readonly exitCode: number;
  readonly stderr: string;
}

type LaunchctlRunner = (args: readonly string[]) => LaunchctlResult;

const defaultLaunchctl: LaunchctlRunner = (args) => {
  const res = Bun.spawnSync(["launchctl", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: res.exitCode,
    stderr: new TextDecoder().decode(res.stderr),
  };
};

const isServiceAbsent = (res: LaunchctlResult): boolean =>
  res.exitCode === 113 ||
  res.exitCode === 3 ||
  /could not find service|no such process/i.test(res.stderr);

/**
 * Boot out the LaunchAgent and wait until `launchctl print` confirms it is absent.
 * "Already absent" succeeds; unexpected probe errors or polling exhaustion fail.
 */
export function stopService(
  target: string,
  launchctl: LaunchctlRunner = defaultLaunchctl,
  sleep: (ms: number) => void = Bun.sleepSync,
): { ok: true } | { ok: false; message: string } {
  launchctl(["bootout", `${target}/${LABEL}`]);
  // bootout returns before launchd finishes; an immediate bootstrap fails with "5: Input/output error".
  for (let i = 0; i < 50; i++) {
    const probe = launchctl(["print", `${target}/${LABEL}`]);
    if (isServiceAbsent(probe)) return { ok: true };
    if (probe.exitCode !== 0) {
      return {
        ok: false,
        message: `launchctl print failed (exit ${probe.exitCode}): ${probe.stderr.trim() || "unknown error"}`,
      };
    }
    if (i < 49) sleep(100);
  }
  return {
    ok: false,
    message: `Timed out waiting for ${LABEL} to unload.`,
  };
}

const run = (cmd: readonly string[]) =>
  Bun.spawnSync([...cmd], { stdout: "inherit", stderr: "inherit" }).exitCode;

type SystemctlRunner = (args: readonly string[]) => LaunchctlResult;

const defaultSystemctl: SystemctlRunner = (args) => {
  const res = Bun.spawnSync(["systemctl", "--user", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: res.exitCode,
    stderr: new TextDecoder().decode(res.stderr),
  };
};

async function installLinuxService(
  paths: ServicePaths,
  cleanPath: string,
): Promise<number> {
  if (Bun.which("systemctl") === null) {
    console.error("Error: systemctl not found. Run `yappr serve` instead.");
    return 1;
  }
  const bun = Bun.which("bun", { PATH: cleanPath }) ?? process.execPath;
  mkdirSync(dirname(paths.log), { recursive: true });
  mkdirSync(dirname(paths.systemd), { recursive: true });
  writeFileSync(
    paths.systemd,
    systemdUnit({ bun, repo: paths.repo, path: cleanPath, log: paths.log }),
  );
  if (run(["systemctl", "--user", "daemon-reload"]) !== 0) return 1;
  if (run(["systemctl", "--user", "enable", SYSTEMD_UNIT]) !== 0) return 1;
  if (run(["systemctl", "--user", "restart", SYSTEMD_UNIT]) !== 0) return 1;
  console.log(`yappr service registered (${paths.systemd}). Log: ${paths.log}`);
  return 0;
}

export function uninstallLinuxService(
  paths: ServicePaths,
  systemctl: SystemctlRunner = defaultSystemctl,
): number {
  const disable = systemctl(["disable", "--now", SYSTEMD_UNIT]);
  const absent = /not loaded|does not exist|no such file/i.test(disable.stderr);
  if (disable.exitCode !== 0 && !absent) {
    console.error(
      `Error: systemctl disable failed (exit ${disable.exitCode}): ${disable.stderr.trim() || "unknown error"}`,
    );
    return 1;
  }
  rmSync(paths.systemd, { force: true });
  const reload = systemctl(["daemon-reload"]);
  if (reload.exitCode !== 0) {
    console.error(
      `Error: systemctl daemon-reload failed (exit ${reload.exitCode}): ${reload.stderr.trim() || "unknown error"}`,
    );
    return 1;
  }
  console.log("yappr service removed.");
  return 0;
}

export async function installService(
  paths: ServicePaths,
  platform: NodeJS.Platform = process.platform,
): Promise<number> {
  const loaded = await loadConfig();
  if (isErr(loaded)) {
    console.error(`Error: ${loaded.error.message}`);
    return 1;
  }
  const authErr = validateServiceAuth(loaded.value, readDotEnv(paths.repo));
  if (authErr) {
    console.error(`Error: ${authErr}`);
    return 1;
  }
  const cleanPath = servicePath(process.env.PATH ?? "", paths.home);
  if (platform === "linux") {
    return installLinuxService(paths, cleanPath);
  }
  if (platform !== "darwin") {
    console.error(
      "yappr's background service is supported on macOS (launchd) and Linux (systemd).",
    );
    return 1;
  }
  const uv = Bun.which("uv", { PATH: cleanPath });
  if (uv === null) {
    console.error("Error: uv not found on PATH. Install uv first.");
    return 1;
  }
  const stopped = stopService(paths.target);
  if (!stopped.ok) {
    console.error(`Error: ${stopped.message}`);
    return 1;
  }
  mkdirSync(dirname(paths.log), { recursive: true });
  mkdirSync(dirname(paths.plist), { recursive: true });
  writeFileSync(
    paths.plist,
    launchAgent({ uv, repo: paths.repo, path: cleanPath, log: paths.log }),
  );
  if (run(["launchctl", "bootstrap", paths.target, paths.plist]) !== 0)
    return 1;
  console.log(`yappr service registered. Log: ${paths.log}`);
  return 0;
}

export function uninstallService(
  paths: ServicePaths,
  launchctl: LaunchctlRunner = defaultLaunchctl,
  sleep: (ms: number) => void = Bun.sleepSync,
  platform: NodeJS.Platform = process.platform,
): number {
  if (platform === "linux") {
    return uninstallLinuxService(paths);
  }
  const stopped = stopService(paths.target, launchctl, sleep);
  if (!stopped.ok) {
    console.error(`Error: ${stopped.message}`);
    return 1;
  }
  rmSync(paths.plist, { force: true });
  console.log("yappr service removed.");
  return 0;
}
