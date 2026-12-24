import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  err,
  flatMap,
  fromSafePromise,
  isErr,
  mapErr,
  type Result,
  type ResultAsync,
} from "@onrails/result";
import {
  type ConfigFile,
  configFilePath,
  loadConfig,
  readDotEnv,
} from "@yappr/sdk/config";
import { type McpServerConfig, readMcpServers } from "@yappr/sdk/mcp";
import { resolveMcpConfigPath } from "@yappr/sdk/paths";
import {
  isLoopback,
  requiredPythonExtras,
  type ServerSettings,
  serverSettings,
} from "@yappr/sdk/server-settings";
import { createSpeechClient, type HealthResponse } from "@yappr/sdk/speech";
import { streamPlayerFor } from "./local-audio.js";
import { bold, cyan, dim, green, red, yellow } from "./paint.js";
import { LABEL, type ServicePaths, SYSTEMD_UNIT } from "./service.js";
import { DEFAULT_OLLAMA_MODEL } from "./services/yappr/chat/provider.js";

/** fail: yappr is broken here. warn: an optional part (mic, service, ollama…) is off. */
type Status = "ok" | "warn" | "fail" | "skip";

interface Verdict {
  readonly status: Status;
  readonly detail: string;
  /** One command or step that clears it. */
  readonly fix?: string;
}

export interface Check {
  readonly id: string;
  readonly run: () => Verdict | Promise<Verdict>;
}

export type Outcome = Verdict & { readonly id: string };

const ok = (detail: string): Verdict => ({ status: "ok", detail });
const skip = (detail: string): Verdict => ({ status: "skip", detail });
const warn = (detail: string, fix: string): Verdict => ({
  status: "warn",
  detail,
  fix,
});
const fail = (detail: string, fix: string): Verdict => ({
  status: "fail",
  detail,
  fix,
});

const DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434";

/** Importable module(s) proving each optional Python extra is installed (any match suffices). */
const EXTRA_MODULES: Readonly<Record<string, readonly string[]>> = {
  mlx: ["mlx_audio"],
  qwen3: ["qwen_tts"],
  pocket: ["pocket_tts"],
  parakeet: ["parakeet_mlx", "onnx_asr"],
  diarize: ["sherpa_onnx"],
};

export interface DoctorEnv {
  readonly platform: NodeJS.Platform;
  readonly arch?: string;
  readonly paths: ServicePaths;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly which: (bin: string, searchPath?: string) => string | null;
  readonly exists: (p: string) => boolean;
  readonly isExecutable: (p: string) => boolean;
  readonly readFile: (p: string) => string;
  readonly readDotEnv: typeof readDotEnv;
  readonly configPath: string;
  readonly mcpPath: string;
  readonly loadConfig: () => Promise<
    { ok: true; value: ConfigFile } | { ok: false; message: string }
  >;
  readonly checkHealth: (
    url: string,
    apiKey?: string,
  ) => Promise<
    | { ok: true; value: HealthResponse }
    | { ok: false; message: string; timedOut?: boolean }
  >;
  /** The agent's launchd state (`running`, `waiting`…), or null when it is not loaded. */
  readonly launchctlState: (target: string, label: string) => string | null;
  /** The systemd user unit state (`active`, `inactive`, `failed`…), or null when unavailable. */
  readonly systemdState?: (unit: string) => string | null;
  /** The models Ollama has pulled, or null when no Ollama answers. */
  readonly ollamaModels: (host: string) => Promise<readonly string[] | null>;
  readonly hasPythonModule: (venv: string, module: string) => boolean;
  /** The commands listening on a TCP port, by name. */
  readonly portHolders: (port: number) => readonly string[];
  /** When this checkout's server on a TCP port started (ms), or null when it is not ours. */
  readonly serverStart: (port: number) => number | null;
  /** The server's source and settings files changed after a time (ms), newest first. */
  readonly changedSince: (ms: number) => readonly string[];
  readonly mcpServers: () => Promise<
    | { ok: true; value: Readonly<Record<string, McpServerConfig>> }
    | { ok: false; message: string }
  >;
}

const DOCTOR_HEALTH_TIMEOUT_MS = 3000;

/** Model names in Ollama's `/api/tags` body; anything malformed reads as none. */
const tagNames = (body: unknown): string[] => {
  const models = (body as { models?: unknown } | null)?.models;
  return Array.isArray(models)
    ? models.flatMap((m) => (typeof m?.name === "string" ? [m.name] : []))
    : [];
};

function readOr(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** A command's output, or "" when it cannot run. */
function outputOf(cmd: string[], env = process.env): string {
  try {
    return Bun.spawnSync(cmd, { env }).stdout.toString();
  } catch {
    return "";
  }
}

/** The processes listening on a TCP port. */
function listeners(port: number): { pid: string; name: string }[] {
  const lsof = Bun.which("lsof") ?? "/usr/sbin/lsof";
  const out = outputOf([lsof, "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"]);
  return [...out.matchAll(/^p(\d+)\nc(.*)$/gm)].map((m) => ({
    pid: m[1] ?? "",
    name: m[2] ?? "",
  }));
}

/** When a process started (ms), if `venv` runs it; else null. */
export function venvProcessStart(pid: string, venv: string): number | null {
  // In the C locale, lstart is 24 characters that Date can parse.
  const line = outputOf(
    ["ps", "-ww", "-o", "lstart=", "-o", "command=", "-p", pid],
    { ...process.env, LC_ALL: "C", TZ: "UTC" },
  );
  const start = Date.parse(`${line.slice(0, 24)} UTC`);
  return line.includes(`${venv}/`) && !Number.isNaN(start) ? start : null;
}

/** Of the server's sources, `.env` and config, the names changed after `ms`, newest first. */
export function changedSince(
  ms: number,
  repo: string,
  configPath: string,
): string[] {
  const python = join(repo, "python");
  return [
    // Two patterns: Bun's scan finds nothing for a brace group with a slash in it.
    ...["*.py", "adapters/*.py"].flatMap((pattern) =>
      [...new Bun.Glob(pattern).scanSync(python)].map((f) => join(python, f)),
    ),
    join(repo, ".env"),
    configPath,
  ]
    .map((path) => ({
      name: basename(path),
      at: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0,
    }))
    .filter((f) => f.at > ms)
    .sort((a, b) => b.at - a.at)
    .map((f) => f.name);
}

export function doctorEnv(paths: ServicePaths): DoctorEnv {
  return {
    platform: process.platform,
    arch: process.arch,
    paths,
    env: Bun.env,
    which: (bin, searchPath) =>
      Bun.which(bin, searchPath ? { PATH: searchPath } : undefined),
    exists: (p) => existsSync(p),
    isExecutable: isExecutableFile,
    readFile: readOr,
    readDotEnv,
    configPath: configFilePath(),
    mcpPath: resolveMcpConfigPath(),
    loadConfig: async () => {
      const r = await loadConfig();
      return isErr(r)
        ? { ok: false, message: r.error.message }
        : { ok: true, value: r.value };
    },
    checkHealth: async (url, apiKey) => {
      const signal = AbortSignal.timeout(DOCTOR_HEALTH_TIMEOUT_MS);
      const r = await createSpeechClient(url, { apiKey }).health({ signal });
      return isErr(r)
        ? { ok: false, message: r.error.message, timedOut: signal.aborted }
        : { ok: true, value: r.value };
    },
    launchctlState: (target, label) => {
      const r = Bun.spawnSync(["launchctl", "print", `${target}/${label}`]);
      if (r.exitCode !== 0) return null;
      return r.stdout.toString().match(/^\s*state = (.+)$/m)?.[1] ?? "unknown";
    },
    systemdState: (unit) => {
      const r = Bun.spawnSync(["systemctl", "--user", "is-active", unit]);
      const state = r.stdout.toString().trim();
      return state || null;
    },
    ollamaModels: async (host) => {
      try {
        const res = await fetch(`${host.replace(/\/+$/, "")}/api/tags`, {
          signal: AbortSignal.timeout(2000),
        });
        if (!res.ok) return null;
        return tagNames(await res.json());
      } catch {
        return null;
      }
    },
    hasPythonModule: (venv, module) =>
      Bun.spawnSync([
        join(venv, "bin/python"),
        "-c",
        "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec(sys.argv[1]) else 1)",
        module,
      ]).exitCode === 0,
    portHolders: (port) => [...new Set(listeners(port).map((l) => l.name))],
    serverStart: (port) => {
      const venv = join(paths.repo, "python/.venv");
      for (const { pid } of listeners(port)) {
        const start = venvProcessStart(pid, venv);
        // ps drops the fraction of the second, so a file saved just before the start looks newer.
        if (start !== null) return start + 1000;
      }
      return null;
    },
    changedSince: (ms) => changedSince(ms, paths.repo, configFilePath()),
    mcpServers: async () => {
      const r = await readMcpServers(resolveMcpConfigPath());
      return isErr(r)
        ? { ok: false, message: r.error.message }
        : { ok: true, value: r.value };
    },
  };
}

/** A launchd plist's `<key>k</key><string>v</string>` value, or the first entry of an array. */
export function plistValue(plist: string, key: string): string | undefined {
  const m = plist.match(
    new RegExp(`<key>${key}</key>\\s*(?:<array>)?\\s*<string>([^<]*)</string>`),
  );
  return m?.[1]
    ?.replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The URL's port when it names this machine, else null. */
function localPort(url: string): number | null {
  try {
    const u = new URL(url);
    if (!isLoopback(u.hostname)) return null;
    return Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  } catch {
    return null;
  }
}

const serverFix = (url: string, platform: NodeJS.Platform) =>
  localPort(url) === null
    ? "check YAPPR_SERVER_URL or [cli] server in config.toml"
    : platform === "darwin" || platform === "linux"
      ? "yappr setup"
      : "yappr serve";

/** Who listens on the server's port, so a down server and a squatter read apart. */
function portNote(url: string, env: DoctorEnv): string {
  const port = localPort(url);
  if (port === null) return "";
  const holders = env.portHolders(port);
  return holders.length === 0
    ? ` (nothing listens on ${port})`
    : ` (port ${port} held by ${holders.join(", ")})`;
}

/**
 * A server that runs older code or settings than this checkout, and how to restart it.
 * shortcut: compares file times, so a branch switch that rewrites a file also counts;
 * have /health report a source hash if that gets noisy.
 */
function staleServer(
  url: string,
  env: DoctorEnv,
): { note: string; fix: string } | null {
  const port = localPort(url);
  const start = port === null ? null : env.serverStart(port);
  const [latest, ...rest] = start === null ? [] : env.changedSince(start);
  if (latest === undefined) return null;
  const { plist, systemd } = env.paths;
  return {
    note: `started before ${latest}${rest.length > 0 ? ` and ${rest.length} more` : ""} changed`,
    fix: env.exists(env.platform === "linux" ? systemd : plist)
      ? "yappr service install"
      : "restart `yappr serve`",
  };
}

/** Why an MCP server cannot start, or null. A server's own PATH decides where its command is. */
const mcpProblem = (
  name: string,
  { command, url, env: own }: McpServerConfig,
  env: DoctorEnv,
) =>
  command
    ? env.which(command, own?.PATH)
      ? null
      : `${name}: ${command} not found`
    : url
      ? null
      : `${name}: needs a command or a url`;

/** Ollama lists a bare model name with its `:latest` tag. */
const hasModel = (models: readonly string[], model: string) =>
  models.some((m) => m === model || m === `${model}:latest`);

/** The server's settings, or the verdict of every check that needs them and cannot have them. */
const settingsOf = (
  env: DoctorEnv,
  loaded: ReturnType<DoctorEnv["loadConfig"]>,
): ResultAsync<ServerSettings, Verdict> =>
  fromSafePromise(loaded).flatMap((cfg): Result<ServerSettings, Verdict> => {
    if (!cfg.ok) return err(skip("the config does not load"));
    const { repo } = env.paths;
    const dotenv = mapErr(env.readDotEnv(repo), (e) =>
      fail(e.message, `fix ${join(repo, ".env")}`),
    );
    return flatMap(dotenv, (vars) =>
      mapErr(serverSettings(cfg.value, env.env, vars), (e) =>
        fail(e.message, `fix ${e.setting}`),
      ),
    );
  });

const PHRASE = "The quick brown fox jumps over the lazy dog.";

const wordsOf = (text: string): string[] =>
  text.toLowerCase().match(/\p{L}+/gu) ?? [];

/** Speech-to-text may miss a word or two; noise or silence misses nearly all of them. */
export function heardPhrase(heard: string): boolean {
  const words = wordsOf(heard);
  const said = wordsOf(PHRASE);
  // Each heard word counts once: "the" is in the phrase twice.
  const matched = said.filter((w) => {
    const at = words.indexOf(w);
    if (at !== -1) words.splice(at, 1);
    return at !== -1;
  });
  return matched.length > said.length / 2;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Proves that the engines work, not only that they loaded: speak a sentence, then transcribe it. */
const speechCheck = (env: DoctorEnv): Check => ({
  id: "speech",
  run: async () => {
    const settings = await settingsOf(env, env.loadConfig());
    if (isErr(settings)) return skip("the settings do not load");
    const { url, apiKey } = settings.value;
    if (!(await env.checkHealth(url, apiKey)).ok) {
      return skip("the server does not answer");
    }
    const client = createSpeechClient(url, { apiKey });
    const start = performance.now();
    const spoken = await client.synthesize(PHRASE);
    const spokenAt = performance.now();
    const spokeIn = `spoke in ${seconds(spokenAt - start)}`;
    if (isErr(spoken)) {
      return fail(
        `could not speak after ${seconds(spokenAt - start)}: ${spoken.error.message}`,
        "yappr logs",
      );
    }
    const heard = await client.transcribe(
      new Blob([spoken.value], { type: "audio/wav" }),
    );
    const heardIn = seconds(performance.now() - spokenAt);
    if (isErr(heard)) {
      return fail(
        `${spokeIn}, could not transcribe after ${heardIn}: ${heard.error.message}`,
        "yappr logs",
      );
    }
    const timing = `${spokeIn}, transcribed in ${heardIn}`;
    const { text } = heard.value;
    return heardPhrase(text)
      ? ok(timing)
      : fail(
          `said "${PHRASE}" but heard "${text.trim()}" (${timing})`,
          `listen to: yappr speak "${PHRASE}"`,
        );
  },
});

export function checks(env: DoctorEnv): readonly Check[] {
  const loaded = env.loadConfig();
  const settings = settingsOf(env, loaded);

  return [
    {
      id: "uv",
      run: () => {
        const bin = env.which("uv");
        return bin ? ok(bin) : fail("uv not found on PATH", "brew install uv");
      },
    },
    {
      id: "python",
      run: async () => {
        const venv = join(env.paths.repo, "python/.venv");
        if (!env.exists(venv)) {
          return fail("python/.venv missing", "yappr setup");
        }
        const python = join(venv, "bin/python");
        if (!env.isExecutable(python)) {
          return fail(`${python} missing or not executable`, "yappr setup");
        }
        const set = await settings;
        const extras = isErr(set)
          ? []
          : requiredPythonExtras(set.value, env.platform, env.arch);
        const missing = extras.filter((extra) => {
          const mods = EXTRA_MODULES[extra] ?? [];
          return (
            mods.length > 0 && !mods.some((m) => env.hasPythonModule(venv, m))
          );
        });
        if (missing.length > 0) {
          return fail(
            `${venv} (missing extra: ${missing.join(", ")})`,
            "yappr setup",
          );
        }
        return ok(
          extras.length === 0 ? venv : `${venv} (extras: ${extras.join(", ")})`,
        );
      },
    },
    {
      id: "ffmpeg",
      run: () => {
        const bin = env.which("ffmpeg");
        return bin
          ? ok(bin)
          : warn(
              "ffmpeg not found (needed for transcribe, voice, scribe, book)",
              "brew install ffmpeg",
            );
      },
    },
    {
      id: "audio",
      run: () => {
        const player = env.platform === "darwin" ? "afplay" : "aplay";
        const bin = env.which(player);
        if (!bin) {
          return warn(
            `${player} not found (needed for speak, voice)`,
            `install ${player}`,
          );
        }
        const live = streamPlayerFor(env.platform);
        return live && !env.which(live.bin)
          ? warn(`${live.bin} not found (needed for voice)`, live.install)
          : ok(bin);
      },
    },
    {
      id: "config",
      run: async () => {
        const cfg = await loaded;
        if (!cfg.ok) return fail(cfg.message, `fix ${env.configPath}`);
        return env.exists(env.configPath)
          ? ok(env.configPath)
          : ok(`defaults (no ${env.configPath})`);
      },
    },
    {
      id: "service",
      run: () => {
        if (env.platform === "linux") {
          if (!env.which("systemctl")) return skip("systemd not available");
          if (!env.exists(env.paths.systemd)) {
            return warn(
              "systemd service not installed (run `yappr serve` or install service)",
              "yappr service install",
            );
          }
          const raw = env.readFile(env.paths.systemd);
          const wd = raw.match(/^\s*WorkingDirectory=(.+)$/m)?.[1]?.trim();
          if (wd && wd !== env.paths.repo) {
            return fail(
              `unit points to ${wd}, expected ${env.paths.repo}`,
              "yappr service install",
            );
          }
          const state = env.systemdState?.(SYSTEMD_UNIT) ?? null;
          if (state !== "active") {
            return fail(
              `${SYSTEMD_UNIT} is ${state ?? "inactive"}`,
              "yappr logs",
            );
          }
          return ok(`${SYSTEMD_UNIT} active (${env.paths.systemd})`);
        }
        if (env.platform !== "darwin") return skip("macOS/Linux service only");
        if (!env.exists(env.paths.plist)) {
          return warn(
            "LaunchAgent not installed (run `yappr serve` or install service)",
            "yappr service install",
          );
        }
        const raw = env.readFile(env.paths.plist);
        const wd = plistValue(raw, "WorkingDirectory");
        if (wd && wd !== env.paths.repo) {
          return fail(
            `plist points to ${wd}, expected ${env.paths.repo}`,
            "yappr service install",
          );
        }
        const program = plistValue(raw, "ProgramArguments");
        if (program === undefined || !env.exists(program)) {
          return fail(
            `the LaunchAgent's uv (${program ?? "none"}) is gone`,
            "yappr service install",
          );
        }
        const state = env.launchctlState(env.paths.target, LABEL);
        if (state === null) {
          return fail(
            `${LABEL} plist exists but is not loaded`,
            "yappr service install",
          );
        }
        if (state !== "running") {
          return fail(`${LABEL} is loaded but ${state}`, "yappr logs");
        }
        if (program.includes("/Cellar/")) {
          return warn(
            `${program} breaks on brew upgrade`,
            "yappr service install",
          );
        }
        return ok(`${LABEL} running (${env.paths.plist})`);
      },
    },
    {
      id: "server",
      run: async () => {
        const set = await settings;
        if (isErr(set)) return set.error;
        const { url, apiKey } = set.value;
        const health = await env.checkHealth(url, apiKey);
        if (!health.ok) {
          const detail = `${health.message}${portNote(url, env)}`;
          const port = localPort(url);
          // A render blocks /health. A restart here would kill it.
          return health.timedOut &&
            port !== null &&
            env.portHolders(port).length > 0
            ? warn(`busy with a render, or stuck: ${detail}`, "yappr logs")
            : fail(detail, serverFix(url, env.platform));
        }
        const { tts, stt, tts_backend, stt_backend, tts_error, stt_error } =
          health.value;
        const stale = staleServer(url, env);
        const fix = stale?.fix ?? "yappr logs";
        const summary = `${url} (tts: ${tts_backend ?? tts}, stt: ${stt_backend ?? stt})${stale ? `, ${stale.note}` : ""}`;
        if (tts !== "ready" || stt !== "ready") {
          const errors = [
            tts !== "ready" && tts_error ? `tts: ${tts_error}` : undefined,
            stt !== "ready" && stt_error ? `stt: ${stt_error}` : undefined,
          ].filter((e): e is string => e !== undefined);
          const detail =
            errors.length > 0
              ? `${summary} — ${errors.join("; ")}`
              : `${summary} — engine not ready`;
          return tts !== "ready" && stt !== "ready"
            ? fail(detail, fix)
            : warn(detail, fix);
        }
        return stale ? warn(summary, fix) : ok(summary);
      },
    },
    {
      id: "ollama",
      run: async () => {
        const cfg = await loaded;
        const cli = cfg.ok ? cfg.value.cli : {};
        if (cli.provider === "openrouter") return skip("using openrouter");
        const host = env.env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST;
        const model = cli.model ?? DEFAULT_OLLAMA_MODEL;
        const models = await env.ollamaModels(host);
        if (models === null) {
          return warn(
            `no Ollama at ${host} (needed for chat, voice, scribe)`,
            "ollama serve",
          );
        }
        return hasModel(models, model)
          ? ok(`${host} has ${model}`)
          : warn(`${model} not pulled at ${host}`, `ollama pull ${model}`);
      },
    },
    {
      id: "openrouter",
      run: async () => {
        const cfg = await loaded;
        const cli = cfg.ok ? cfg.value.cli : {};
        if (cli.provider !== "openrouter") return skip("using ollama");
        if (!env.env.OPENROUTER_API_KEY?.trim()) {
          return warn(
            "OPENROUTER_API_KEY not set (needed for chat, voice, scribe)",
            "export OPENROUTER_API_KEY=…",
          );
        }
        return cli.model
          ? ok(cli.model)
          : warn(
              "no model set for openrouter",
              `set [cli] model in ${env.configPath}`,
            );
      },
    },
    {
      id: "mcp",
      run: async () => {
        if (!env.exists(env.mcpPath)) return skip("no mcp.json");
        const fix = `fix ${env.mcpPath}`;
        const servers = await env.mcpServers();
        if (!servers.ok) {
          return warn(`${servers.message} (stops chat, voice)`, fix);
        }
        const problems = Object.entries(servers.value).flatMap(
          ([name, server]) => mcpProblem(name, server, env) ?? [],
        );
        return problems.length > 0
          ? warn(problems.join("; "), fix)
          : ok(env.mcpPath);
      },
    },
  ];
}

async function settle(check: Check): Promise<Outcome> {
  try {
    return { id: check.id, ...(await check.run()) };
  } catch (e) {
    return {
      id: check.id,
      ...fail(e instanceof Error ? e.message : String(e), "report this"),
    };
  }
}

export const runChecks = (list: readonly Check[]) =>
  Promise.all(list.map(settle));

/** Every check. `deep` adds a spoken round trip, last: its render blocks the server's /health. */
export async function diagnose(
  env: DoctorEnv,
  { deep = false }: { deep?: boolean } = {},
): Promise<readonly Outcome[]> {
  const outcomes = await runChecks(checks(env));
  return deep
    ? [...outcomes, ...(await runChecks([speechCheck(env)]))]
    : outcomes;
}

const MARK: Readonly<Record<Status, string>> = {
  ok: green("✓"),
  warn: yellow("!"),
  fail: red("✗"),
  skip: dim("–"),
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Each distinct fix once, with the checks it clears. */
function steps(list: readonly Outcome[]): string[] {
  const by = new Map<string, string[]>();
  for (const o of list) {
    if (o.fix !== undefined) by.set(o.fix, [...(by.get(o.fix) ?? []), o.id]);
  }
  return [...by].map(([fix, ids]) => `${fix}  ${dim(`(${ids.join(", ")})`)}`);
}

const numbered = (title: string, list: readonly string[]) =>
  list.length === 0
    ? []
    : ["", bold(title), ...list.map((s, i) => cyan(`  ${i + 1}. `) + s)];

/**
 * One line per check, skipped checks folded into one, then a verdict and the fixes in order:
 * failures first, then warnings. Same input, same text.
 */
export function report(outcomes: readonly Outcome[]): string {
  const shown = outcomes.filter((o) => o.status !== "skip");
  const skipped = outcomes.filter((o) => o.status === "skip").map((o) => o.id);
  const width = Math.max(0, ...shown.map((o) => o.id.length)) + 2;
  const count = (s: Status) => outcomes.filter((o) => o.status === s).length;
  const failed = outcomes.filter((o) => o.status === "fail");
  const required = steps(failed);
  const recommended = steps(outcomes.filter((o) => o.status === "warn")).filter(
    (s) => !required.includes(s),
  );
  return [
    ...shown.map((o) => `  ${MARK[o.status]} ${o.id.padEnd(width)}${o.detail}`),
    ...(skipped.length === 0
      ? []
      : [dim(`  – skipped: ${skipped.join(", ")}`)]),
    "",
    `${failed.length === 0 ? green(bold("Healthy")) : red(bold("Blocked"))} — ${count("ok")} ok · ${plural(count("warn"), "warning")} · ${failed.length} failed`,
    ...numbered("Next steps:", required),
    ...numbered("Recommended:", recommended),
  ].join("\n");
}

/** Exit status: 1 when any check failed; warnings are optional parts. */
export const exitCode = (outcomes: readonly Outcome[]) =>
  outcomes.some((o) => o.status === "fail") ? 1 : 0;
