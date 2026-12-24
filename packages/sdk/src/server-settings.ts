import path from "node:path";
import {
  err,
  flatMap,
  map,
  ok,
  type Result,
  type ResultAsync,
} from "@onrails/result";
import type { TaggedError } from "@yappr/lib/result";

import {
  type CliConfig,
  type ConfigFile,
  type ConfigFileError,
  loadConfig,
  PortSchema,
  readDotEnv,
  ServerUrlSchema,
} from "./config.js";
import { DEFAULT_SERVER_URL } from "./speech.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The engines that the server on this machine runs. */
export interface EngineSettings {
  readonly ttsBackend?: string;
  readonly sttBackend?: string;
  readonly sttDiarize: boolean;
  /** The Breeze HTTP server to call; unset means that Breeze runs in-process. */
  readonly breezeUrl?: string;
}

/** The Yappr server's settings as this machine's CLI and Studio see them. */
export interface ServerSettings extends EngineSettings {
  /** The `[cli]` table: defaults for flags. */
  readonly cli: CliConfig;
  /** Where clients reach the server. It can be on another machine. */
  readonly url: string;
  /** Where the server on this machine answers, whatever `url` is. */
  readonly localUrl: string;
  /** The key to send it, when it wants one. */
  readonly apiKey?: string;
  /** The address it binds. */
  readonly host: string;
}

/** A `YAPPR_*` variable or `config.toml` port that cannot be used; `setting` names it. */
export type ServerSettingsError = TaggedError<"ServerSettingsError"> & {
  readonly setting: string;
};

/** This checkout: the server reads the `.env` at its root. */
const REPO = path.resolve(import.meta.dir, "../../..");

/** The spellings of true that the server accepts. */
const TRUTHY = /^(1|t|true|y|yes|on)$/i;

const invalid = (setting: string, want: string, got: string) =>
  err<ServerSettingsError>({
    kind: "ServerSettingsError",
    setting,
    message: `${setting} must be ${want}, got "${got}".`,
  });

const lookup = (env: Env, dotenv: Env) => (name: string) =>
  env[name]?.trim() || dotenv[name]?.trim() || undefined;

function engineSettings(
  file: ConfigFile,
  env: Env,
  dotenv: Env,
): EngineSettings {
  const set = lookup(env, dotenv);
  const diarize = set("YAPPR_STT_DIARIZE");
  return {
    ttsBackend: (set("YAPPR_TTS_BACKEND") ?? file.ttsBackend)?.toLowerCase(),
    sttBackend: (set("YAPPR_STT_BACKEND") ?? file.sttBackend)?.toLowerCase(),
    sttDiarize: diarize ? TRUTHY.test(diarize) : (file.sttDiarize ?? false),
    breezeUrl:
      (
        env.YAPPR_BREEZE_URL ??
        dotenv.YAPPR_BREEZE_URL ??
        file.breezeUrl
      )?.trim() || undefined,
  };
}

/** The host to call for a server that binds `host`. */
const reachable = (host: string) =>
  isLoopback(host) || host === "0.0.0.0" || host === "::"
    ? "localhost"
    : host.includes(":")
      ? `[${host}]`
      : host;

/**
 * Join the three places a setting can live, first match wins: the shell's `YAPPR_*`
 * variables, the checkout's `.env`, then `config.toml`. `python/config.py` reads the
 * same places in the same order. A blank variable counts as unset, except a blank
 * `YAPPR_BREEZE_URL`, which turns `breeze_url` off.
 */
export function serverSettings(
  file: ConfigFile,
  env: Env,
  dotenv: Env,
): Result<ServerSettings, ServerSettingsError> {
  const set = lookup(env, dotenv);

  const url = set("YAPPR_SERVER_URL");
  if (url && !ServerUrlSchema.safeParse(url).success) {
    return invalid("YAPPR_SERVER_URL", "an http(s) URL", url);
  }
  const portText = set("YAPPR_PORT");
  const portValue = portText ?? file.port;
  const port = PortSchema.optional().safeParse(portValue);
  if (!port.success) {
    return invalid(
      portText ? "YAPPR_PORT" : "port in config.toml",
      "a port number",
      String(portValue),
    );
  }
  const host = set("YAPPR_HOST") ?? file.host ?? "127.0.0.1";
  return ok({
    ...engineSettings(file, env, dotenv),
    cli: file.cli,
    url:
      url ??
      file.cli.server ??
      (port.data ? `http://localhost:${port.data}` : DEFAULT_SERVER_URL),
    apiKey: set("YAPPR_API_KEY") ?? file.apiKey,
    localUrl: `http://${reachable(host)}:${port.data ?? 8000}`,
    host,
  });
}

interface LoadOptions {
  readonly env?: Env;
  readonly repo?: string;
  readonly file?: string;
}

/**
 * Read the settings. A `config.toml` or `.env` that does not load, or a bad variable, is an
 * error and never a default: the default server is not the one the user chose.
 */
export const loadServerSettings = ({
  env = Bun.env,
  repo = REPO,
  file,
}: LoadOptions = {}): ResultAsync<
  ServerSettings,
  ConfigFileError | ServerSettingsError
> =>
  loadConfig(file).flatMap((config) =>
    flatMap(readDotEnv(repo), (dotenv) => serverSettings(config, env, dotenv)),
  );

/** Read only the engines, to run them here: a bad client URL is no reason not to. */
export const loadEngineSettings = ({
  env = Bun.env,
  repo = REPO,
  file,
}: LoadOptions = {}): ResultAsync<EngineSettings, ConfigFileError> =>
  loadConfig(file).flatMap((config) =>
    map(readDotEnv(repo), (dotenv) => engineSettings(config, env, dotenv)),
  );

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Whether a host name or address, as in a setting or in `URL.hostname`, is this machine only. */
export const isLoopback = (host: string) => LOOPBACK.has(host.toLowerCase());

const BACKEND_EXTRA: Readonly<Record<string, string>> = {
  qwen3: "mlx",
  ming: "mlx",
  breeze: "mlx",
  pocket: "pocket",
  parakeet: "parakeet",
};

/** Optional Python extras (`uv sync --extra …`) that the chosen engines need. */
export function requiredPythonExtras(
  { ttsBackend: tts, sttBackend: stt, sttDiarize, breezeUrl }: EngineSettings,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string[] {
  const extras = new Set<string>();
  if (tts === "qwen3") {
    extras.add(platform === "darwin" && arch === "arm64" ? "mlx" : "qwen3");
  } else if (tts && BACKEND_EXTRA[tts] && !(tts === "breeze" && breezeUrl)) {
    extras.add(BACKEND_EXTRA[tts]);
  }
  if (stt && BACKEND_EXTRA[stt]) extras.add(BACKEND_EXTRA[stt]);
  if (sttDiarize) extras.add("diarize");
  return [...extras];
}
