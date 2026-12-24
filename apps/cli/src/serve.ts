import { existsSync } from "node:fs";
import path from "node:path";
import { isErr } from "@onrails/result";
import { loadEngineSettings } from "@yappr/sdk/server-settings";
import { type LocalBreeze, localBreeze, wantedBreeze } from "./breeze.js";
import { step } from "./paint.js";

/** Poll `check` until it returns true or `timeoutMs` elapses, bounding each probe and sleep. */
export async function waitUntilHealthy(
  check: (signal: AbortSignal) => Promise<boolean>,
  timeoutMs = 30_000,
  pollMs = 500,
  sleep: (ms: number) => Promise<unknown> = (ms) => Bun.sleep(ms),
  now: () => number = Date.now,
): Promise<boolean> {
  const deadline = now() + timeoutMs;
  while (true) {
    const remaining = deadline - now();
    if (remaining <= 0) return false;
    if (await check(AbortSignal.timeout(remaining))) return true;
    const wait = Math.min(pollMs, deadline - now());
    if (wait <= 0) return false;
    await sleep(wait);
  }
}

async function isHttpHealthy(
  url: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/health`, { signal });
    return res.ok;
  } catch {
    return false;
  }
}

export interface Program {
  readonly cmd: readonly string[];
  readonly cwd: string;
}

/** A server that `main` calls. It is ready when `<url>/health` answers. */
export interface Companion extends Program {
  readonly name: string;
  readonly url: string;
  /** Why it cannot start here, when nothing answers at `url` yet. */
  readonly missing?: string;
}

function signalProcessGroup(
  proc: ReturnType<typeof Bun.spawn>,
  sig: NodeJS.Signals,
) {
  try {
    process.kill(-proc.pid, sig);
  } catch {
    proc.kill(sig);
  }
}

/**
 * Run `main` until it exits, and return its exit code. A `companion` that does not
 * answer yet is started first; if it exits or stays silent, `main` never starts and the
 * code is 1. Ctrl+C, SIGTERM and SIGHUP stop both, and so does the end of `main`.
 */
export async function supervise(
  main: Program,
  companion?: Companion,
  readyTimeoutMs = 180_000,
): Promise<number> {
  const children: ReturnType<typeof Bun.spawn>[] = [];
  const shutdown = new AbortController();
  let shutdownExit = 0;

  const start = ({ cmd, cwd }: Program) => {
    const child = Bun.spawn([...cmd], {
      cwd,
      stdio: ["inherit", "inherit", "inherit"],
      detached: true,
    });
    children.push(child);
    return child;
  };
  const signalAll = (sig: NodeJS.Signals) => {
    for (const child of children) signalProcessGroup(child, sig);
  };
  const requestShutdown = (sig: NodeJS.Signals, code: number) => {
    if (shutdown.signal.aborted) {
      if (sig === "SIGINT") signalAll("SIGKILL");
      return;
    }
    shutdownExit = code;
    shutdown.abort();
    signalAll(sig);
  };
  const onSigint = () => requestShutdown("SIGINT", 130);
  const onTerm = () => requestShutdown("SIGTERM", 143);
  const onHup = () => requestShutdown("SIGHUP", 129);

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onTerm);
  process.on("SIGHUP", onHup);

  try {
    if (companion) {
      const { name, url, missing } = companion;
      const answers = (signal: AbortSignal) =>
        isHttpHealthy(url, AbortSignal.any([shutdown.signal, signal]));
      const running = await answers(AbortSignal.timeout(5_000));
      if (shutdown.signal.aborted) return shutdownExit;
      if (!running && missing) console.error(missing);
      if (!running && !missing) {
        step(name, `starting it on ${url}`);
        let exited = false;
        void start(companion).exited.then(() => {
          exited = true;
        });
        const ready = await waitUntilHealthy(
          async (signal) =>
            shutdown.signal.aborted || exited || answers(signal),
          readyTimeoutMs,
        );
        if (shutdown.signal.aborted) return shutdownExit;
        if (!ready || exited) {
          console.error(`${name} did not become healthy at ${url}.`);
          return 1;
        }
      }
    }
    return await start(main).exited;
  } finally {
    signalAll("SIGTERM");
    await Promise.allSettled(children.map((c) => c.exited));
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onTerm);
    process.off("SIGHUP", onHup);
  }
}

/** The Breeze server the settings want on this machine, or undefined when they want none. */
async function breezeCompanion(
  breeze: LocalBreeze,
): Promise<Companion | undefined> {
  const settings = await loadEngineSettings();
  if (isErr(settings)) {
    // The Python server reads its own settings, so it can still start.
    console.error(`Warning: ${settings.error.message}`);
    return undefined;
  }
  const at = wantedBreeze(settings.value);
  return at
    ? {
        name: "breeze",
        url: at.url,
        cmd: breeze.command(at),
        cwd: breeze.dir,
        missing: breeze.isInstalled()
          ? undefined
          : `No Breeze server answers at ${at.url}, and ${breeze.dir} has no complete install. Run \`yappr setup\` to install it.`,
      }
    : undefined;
}

/** Run the Python server of the checkout in `repo`, with its Breeze server when the settings want one. */
export async function serve(repo: string): Promise<number> {
  const venvPython = path.join(repo, "python", ".venv", "bin", "python");
  const cmd = existsSync(venvPython)
    ? [venvPython, "python/server.py"]
    : ["uv", "--project", "python", "run", "python", "python/server.py"];
  return supervise({ cmd, cwd: repo }, await breezeCompanion(localBreeze()));
}
