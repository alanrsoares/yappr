import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { userHomeDir } from "@yappr/sdk/paths";

/**
 * Yappr inference server as a macOS login service (launchd LaunchAgent):
 *
 *   yappr service install    write the plist and (re)start the server
 *   yappr service uninstall  stop it and remove the agent
 */
export const LABEL = "local.yappr";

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

export interface ServicePaths {
  readonly home: string;
  readonly repo: string;
  readonly plist: string;
  readonly target: string;
  readonly log: string;
}

export function servicePaths(): ServicePaths {
  const home = userHomeDir();
  return {
    home,
    repo: resolve(import.meta.dir, "../../.."),
    plist: join(home, "Library/LaunchAgents", `${LABEL}.plist`),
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

const run = (cmd: readonly string[]) =>
  Bun.spawnSync([...cmd], { stdout: "inherit", stderr: "inherit" }).exitCode;

// Not running is fine for both commands; launchctl says so on stderr.
function stop({ target }: ServicePaths) {
  Bun.spawnSync(["launchctl", "bootout", `${target}/${LABEL}`]);
  // bootout returns before launchd finishes; an immediate bootstrap fails with "5: Input/output error".
  for (let i = 0; i < 50; i++) {
    if (
      Bun.spawnSync(["launchctl", "print", `${target}/${LABEL}`]).exitCode !== 0
    )
      return;
    Bun.sleepSync(100);
  }
}

export function installService(paths: ServicePaths): number {
  const path = servicePath(process.env.PATH ?? "", paths.home);
  const uv = Bun.which("uv", { PATH: path });
  if (uv === null) {
    console.error("Error: uv not found on PATH. Install uv first.");
    return 1;
  }
  mkdirSync(dirname(paths.log), { recursive: true });
  mkdirSync(dirname(paths.plist), { recursive: true });
  writeFileSync(
    paths.plist,
    launchAgent({ uv, repo: paths.repo, path, log: paths.log }),
  );
  stop(paths);
  if (run(["launchctl", "bootstrap", paths.target, paths.plist]) !== 0)
    return 1;
  console.log(`yappr service running. Log: ${paths.log}`);
  return 0;
}

export function uninstallService(paths: ServicePaths): number {
  stop(paths);
  rmSync(paths.plist, { force: true });
  console.log("yappr service removed.");
  return 0;
}
