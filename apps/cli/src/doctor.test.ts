import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { err, ok } from "@onrails/result";
import {
  changedSince,
  checks,
  type DoctorEnv,
  diagnose,
  exitCode,
  heardPhrase,
  plistValue,
  report,
  runChecks,
  venvProcessStart,
} from "./doctor.js";
import { launchAgent, SYSTEMD_UNIT, systemdUnit } from "./service.js";

function makeEnv(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  const repo = "/Users/me/dev/yappr";
  const plist = "/Users/me/Library/LaunchAgents/local.yappr.plist";
  const systemd = `/Users/me/.config/systemd/user/${SYSTEMD_UNIT}`;
  const plistContent = launchAgent({
    uv: "/opt/homebrew/bin/uv",
    repo,
    path: "/opt/homebrew/bin:/usr/bin",
    log: "/Users/me/.yappr/yappr.log",
  });
  const systemdContent = systemdUnit({
    bun: "/Users/me/.bun/bin/bun",
    repo,
    path: "/Users/me/.bun/bin:/usr/bin",
    log: "/Users/me/.yappr/yappr.log",
  });
  return {
    platform: "darwin",
    paths: {
      home: "/Users/me",
      repo,
      plist,
      systemd,
      target: "gui/501",
      log: "/Users/me/.yappr/yappr.log",
    },
    env: {},
    which: (bin) => `/opt/homebrew/bin/${bin}`,
    exists: (p) =>
      p === `${repo}/python/.venv` ||
      p === plist ||
      p === systemd ||
      p === "/opt/homebrew/bin/uv",
    isExecutable: (p) => p === `${repo}/python/.venv/bin/python`,
    readFile: (p) =>
      p === plist ? plistContent : p === systemd ? systemdContent : "",
    readDotEnv: () => ok({}),
    configPath: "/Users/me/.config/yappr/config.toml",
    mcpPath: "/Users/me/.config/yappr/mcp.json",
    loadConfig: async () => ({ ok: true, value: { cli: {} } }),
    checkHealth: async () => ({
      ok: true,
      value: {
        tts: "ready",
        stt: "ready",
        tts_backend: "kokoro",
        stt_backend: "whisper",
      },
    }),
    launchctlState: () => "running",
    systemdState: () => "active",
    ollamaModels: async () => ["qwen2.5:14b"],
    hasPythonModule: () => true,
    portHolders: () => [],
    serverStart: () => null,
    changedSince: () => [],
    mcpServers: async () => ({ ok: true, value: {} }),
    ...overrides,
  };
}

describe("plistValue", () => {
  it("reads XML-escaped values by key", () => {
    const raw = "<key>WorkingDirectory</key><string>/a/b&amp;c</string>";
    expect(plistValue(raw, "WorkingDirectory")).toBe("/a/b&c");
    expect(plistValue(raw, "Missing")).toBeUndefined();
  });

  it("reads the first entry of an array", () => {
    const raw =
      "<key>ProgramArguments</key>\n  <array><string>/bin/uv</string><string>run</string></array>";
    expect(plistValue(raw, "ProgramArguments")).toBe("/bin/uv");
  });
});

const find = async (env: DoctorEnv, id: string) =>
  (await runChecks(checks(env))).find((o) => o.id === id);

describe("doctor", () => {
  it("reports healthy when all checks pass", async () => {
    const outcomes = await runChecks(checks(makeEnv()));
    expect(exitCode(outcomes)).toBe(0);
    const out = report(outcomes);
    expect(out).toContain("Healthy");
    expect(out).toContain("kokoro");
    expect(out).toContain("skipped: openrouter, mcp");
  });

  it("exits 1 and deduplicates fixes when uv, venv, and server fail", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({
          which: (bin) => (bin === "uv" ? null : `/usr/bin/${bin}`),
          exists: () => false,
          checkHealth: async () => ({
            ok: false,
            message: "No Yappr server at http://localhost:8000 (ECONNREFUSED).",
          }),
          ollamaModels: async () => null,
        }),
      ),
    );
    expect(exitCode(outcomes)).toBe(1);
    const out = report(outcomes);
    expect(out).toContain("Blocked");
    expect(out).toContain("Next steps:");
    expect(out).toContain("yappr setup  ");
    expect(out).toContain("(python, server)");
    expect(out).toContain("Recommended:");
    expect(out).toContain("yappr service install  ");
    expect(out).toContain("(service)");
  });

  it("checks systemd user service on linux", async () => {
    const active = await runChecks(checks(makeEnv({ platform: "linux" })));
    expect(active.find((o) => o.id === "service")?.status).toBe("ok");
    expect(exitCode(active)).toBe(0);

    const missing = await runChecks(
      checks(
        makeEnv({ platform: "linux", exists: (p) => p.endsWith(".venv") }),
      ),
    );
    expect(missing.find((o) => o.id === "service")?.status).toBe("warn");
    expect(missing.find((o) => o.id === "service")?.fix).toBe(
      "yappr service install",
    );
  });

  it("fails python check when configured backend extra is missing", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({
          loadConfig: async () => ({
            ok: true,
            value: { cli: {}, ttsBackend: "qwen3" },
          }),
          arch: "arm64",
          hasPythonModule: () => false,
        }),
      ),
    );
    expect(exitCode(outcomes)).toBe(1);
    const py = outcomes.find((o) => o.id === "python");
    expect(py?.status).toBe("fail");
    expect(py?.detail).toContain("missing extra: mlx");
    expect(py?.fix).toBe("yappr setup");
  });

  it("fails python check when venv exists but interpreter is missing", async () => {
    const outcomes = await runChecks(
      checks(makeEnv({ isExecutable: () => false })),
    );
    expect(exitCode(outcomes)).toBe(1);
    const py = outcomes.find((o) => o.id === "python");
    expect(py?.status).toBe("fail");
    expect(py?.detail).toContain("bin/python missing or not executable");
    expect(py?.fix).toBe("yappr setup");
  });

  it("checks extras configured in the repository .env", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({
          readDotEnv: () => ok({ YAPPR_TTS_BACKEND: "pocket" }),
          hasPythonModule: () => false,
        }),
      ),
    );
    expect(exitCode(outcomes)).toBe(1);
    const py = outcomes.find((o) => o.id === "python");
    expect(py?.status).toBe("fail");
    expect(py?.detail).toContain("missing extra: pocket");
  });

  it("does not call the default server when the settings do not load", async () => {
    const asked: string[] = [];
    const checkHealth: DoctorEnv["checkHealth"] = async (url) => {
      asked.push(url);
      return { ok: false, message: "down" };
    };
    const broken = makeEnv({
      checkHealth,
      loadConfig: async () => ({ ok: false, message: "bad toml" }),
    });
    expect((await find(broken, "server"))?.status).toBe("skip");
    const badUrl = makeEnv({ checkHealth, env: { YAPPR_SERVER_URL: "gpu:1" } });
    expect(await find(badUrl, "server")).toMatchObject({
      status: "fail",
      fix: "fix YAPPR_SERVER_URL",
    });
    const locked = makeEnv({
      checkHealth,
      readDotEnv: () => err({ kind: "ConfigFileError", message: "EACCES" }),
    });
    expect(await find(locked, "server")).toMatchObject({
      status: "fail",
      detail: "EACCES",
      fix: "fix /Users/me/dev/yappr/.env",
    });
    expect(asked).toEqual([]);
  });

  it("fails server check when neither speech engine is ready", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({
          checkHealth: async () => ({
            ok: true,
            value: {
              tts: "unavailable",
              stt: "unavailable",
              tts_backend: null,
              stt_backend: null,
              tts_error: "RuntimeError: tts failed",
              stt_error: "RuntimeError: stt failed",
            },
          }),
        }),
      ),
    );
    expect(exitCode(outcomes)).toBe(1);
    const server = outcomes.find((o) => o.id === "server");
    expect(server?.status).toBe("fail");
    expect(server?.detail).toContain("tts: RuntimeError: tts failed");
    expect(server?.detail).toContain("stt: RuntimeError: stt failed");
  });

  it("shows engine load error from /health when an engine is unavailable", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({
          checkHealth: async () => ({
            ok: true,
            value: {
              tts: "unavailable",
              stt: "ready",
              tts_backend: null,
              stt_backend: "whisper",
              tts_error: "ModuleNotFoundError: No module named 'mlx'",
            },
          }),
        }),
      ),
    );
    const server = outcomes.find((o) => o.id === "server");
    expect(server?.status).toBe("warn");
    expect(server?.detail).toContain(
      "tts: ModuleNotFoundError: No module named 'mlx'",
    );
  });

  it("fails service when launchd has it loaded but not running", async () => {
    const service = await find(
      makeEnv({ launchctlState: () => "spawn scheduled" }),
      "service",
    );
    expect(service?.status).toBe("fail");
    expect(service?.detail).toContain("loaded but spawn scheduled");
    expect(service?.fix).toBe("yappr logs");
  });

  it("fails service when the plist's uv is gone", async () => {
    const service = await find(
      makeEnv({ exists: (p) => !p.endsWith("/uv") }),
      "service",
    );
    expect(service?.status).toBe("fail");
    expect(service?.detail).toContain("uv (/opt/homebrew/bin/uv) is gone");
  });

  it("warns when the plist's uv sits in a brew Cellar", async () => {
    const cellar = "/opt/homebrew/Cellar/uv/0.9.0/bin/uv";
    const service = await find(
      makeEnv({
        exists: () => true,
        readFile: (p) =>
          p.endsWith(".plist")
            ? launchAgent({
                uv: cellar,
                repo: "/Users/me/dev/yappr",
                path: "",
                log: "",
              })
            : "",
      }),
      "service",
    );
    expect(service?.status).toBe("warn");
    expect(service?.detail).toContain("breaks on brew upgrade");
  });

  it.each([
    [["qwen2.5:14b"], undefined, "ok"],
    [["llama3:latest"], "llama3", "ok"],
    [["bge-m3:latest"], undefined, "warn"],
  ] as const)("ollama has %p, model %p: %s", async (models, model, status) => {
    const ollama = await find(
      makeEnv({
        ollamaModels: async () => models,
        loadConfig: async () => ({ ok: true, value: { cli: { model } } }),
      }),
      "ollama",
    );
    expect(ollama?.status).toBe(status);
  });

  it("warns when only the player that voice streams to is missing", async () => {
    const audio = await find(
      makeEnv({ which: (bin) => (bin === "play" ? null : `/bin/${bin}`) }),
      "audio",
    );
    expect(audio).toMatchObject({ status: "warn", fix: "brew install sox" });
    expect(audio?.detail).toContain("needed for voice");
  });

  it("suggests pulling a missing ollama model", async () => {
    const ollama = await find(
      makeEnv({ ollamaModels: async () => [] }),
      "ollama",
    );
    expect(ollama?.fix).toBe("ollama pull qwen2.5:14b");
  });

  it.each([
    [{ OPENROUTER_API_KEY: "k" }, "x/y", "ok"],
    [{}, "x/y", "warn"],
    [{ OPENROUTER_API_KEY: "k" }, undefined, "warn"],
  ] as const)(
    "openrouter with env %p, model %p: %s",
    async (env, model, status) => {
      const e = makeEnv({
        env,
        loadConfig: async () => ({
          ok: true,
          value: { cli: { provider: "openrouter", model } },
        }),
      });
      expect((await find(e, "openrouter"))?.status).toBe(status);
      expect((await find(e, "ollama"))?.status).toBe("skip");
    },
  );

  it.each([
    [[], "nothing listens on 8000"],
    [["node"], "port 8000 held by node"],
  ] as const)("names who holds the server port: %p", async (holders, note) => {
    const server = await find(
      makeEnv({
        checkHealth: async () => ({ ok: false, message: "No Yappr server" }),
        portHolders: () => holders,
      }),
      "server",
    );
    expect(server?.status).toBe("fail");
    expect(server?.detail).toContain(note);
  });

  it.each([
    [["python3.13"], "warn", "yappr logs"],
    [[], "fail", "yappr setup"],
  ] as const)(
    "never advises a restart while a render blocks /health: port held by %p",
    async (holders, status, fix) => {
      const server = await find(
        makeEnv({
          checkHealth: async () => ({
            ok: false,
            message: "The operation timed out.",
            timedOut: true,
          }),
          portHolders: () => holders,
        }),
        "server",
      );
      expect(server).toMatchObject({ status, fix });
    },
  );

  describe("a server older than the checkout", () => {
    const stale: Partial<DoctorEnv> = {
      serverStart: () => 1,
      changedSince: () => ["server.py", "config.toml"],
    };

    it("warns and restarts the service", async () => {
      const server = await find(makeEnv(stale), "server");
      expect(server).toMatchObject({
        status: "warn",
        fix: "yappr service install",
      });
      expect(server?.detail).toContain(
        "started before server.py and 1 more changed",
      );
    });

    it("does not install a service over a foreground server", async () => {
      const server = await find(
        makeEnv({ ...stale, exists: (p) => p.endsWith(".venv") }),
        "server",
      );
      expect(server?.fix).toBe("restart `yappr serve`");
    });

    it("advises the restart before the logs when an engine failed", async () => {
      const server = await find(
        makeEnv({
          ...stale,
          checkHealth: async () => ({
            ok: true,
            value: { tts: "unavailable", stt: "ready", tts_error: "boom" },
          }),
        }),
        "server",
      );
      expect(server).toMatchObject({
        status: "warn",
        fix: "yappr service install",
      });
      expect(server?.detail).toContain("boom");
    });

    it("says nothing about a server that this checkout does not run", async () => {
      const server = await find(
        makeEnv({ ...stale, serverStart: () => null }),
        "server",
      );
      expect(server?.status).toBe("ok");
    });
  });

  it("lists changed server sources and settings, newest first", async () => {
    const repo = mkdtempSync(join(tmpdir(), "yappr-doctor-"));
    const config = join(repo, "config.toml");
    const touch = async (path: string, sec: number) => {
      mkdirSync(dirname(path), { recursive: true });
      await Bun.write(path, "");
      utimesSync(path, sec, sec);
    };
    await touch(join(repo, "python/server.py"), 300);
    await touch(join(repo, "python/adapters/kokoro_engine.py"), 400);
    await touch(join(repo, "python/config.py"), 100);
    await touch(join(repo, "python/tests/test_server.py"), 500);
    await touch(config, 350);
    expect(changedSince(200_000, repo, config)).toEqual([
      "kokoro_engine.py",
      "config.toml",
      "server.py",
    ]);
  });

  it("reads the start of a process only when the venv runs it", () => {
    const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(9e3)"]);
    const pid = String(child.pid);
    const start = venvProcessStart(pid, dirname(process.execPath));
    const other = venvProcessStart(pid, "/no/such/venv");
    child.kill();
    expect(start).toBeGreaterThan(Date.now() - 60_000);
    expect(start).toBeLessThanOrEqual(Date.now());
    expect(other).toBeNull();
  });

  describe("--deep", () => {
    const deep = async (
      transcribe: () => Response,
      up = true,
      overrides: Partial<DoctorEnv> = {},
      synthesize = () => new Response(new Uint8Array(4)),
    ) => {
      const calls: string[] = [];
      const server = Bun.serve({
        port: 0,
        fetch(req) {
          const { pathname } = new URL(req.url);
          calls.push(pathname);
          return pathname === "/synthesize" ? synthesize() : transcribe();
        },
      });
      const env = makeEnv({
        env: { YAPPR_SERVER_URL: server.url.origin },
        ...(!up && {
          checkHealth: async () => ({ ok: false, message: "down" }),
        }),
        ...overrides,
      });
      const outcomes = await diagnose(env, { deep: true });
      await server.stop(true);
      return { calls, speech: outcomes.at(-1) };
    };
    const hears = (text: string) => () => Response.json({ text });

    it("passes when the server hears what it said", async () => {
      const { calls, speech } = await deep(
        hears("the quick brown fox jumped over the lazy dog"),
      );
      expect(calls).toEqual(["/synthesize", "/transcribe"]);
      expect(speech).toMatchObject({ id: "speech", status: "ok" });
    });

    it("fails on noise, although the engines are ready", async () => {
      const { speech } = await deep(hears("Thank you."));
      expect(speech?.status).toBe("fail");
      expect(speech?.detail).toMatch(
        /heard "Thank you\." \(spoke in [\d.]+ s, transcribed in [\d.]+ s\)$/,
      );
    });

    it("fails when an engine errors", async () => {
      const { speech } = await deep(() => new Response("no", { status: 503 }));
      expect(speech?.status).toBe("fail");
      expect(speech?.detail).toMatch(
        /^spoke in [\d.]+ s, could not transcribe after [\d.]+ s: /,
      );
    });

    it("times a failed synthesis and does not transcribe", async () => {
      const { calls, speech } = await deep(
        hears(""),
        true,
        {},
        () => new Response("no", { status: 503 }),
      );
      expect(calls).toEqual(["/synthesize"]);
      expect(speech?.status).toBe("fail");
      expect(speech?.detail).toMatch(/^could not speak after [\d.]+ s: /);
    });

    it("does not test a fallback server when the config is broken", async () => {
      const { calls, speech } = await deep(hears(""), true, {
        loadConfig: async () => ({ ok: false, message: "bad toml" }),
      });
      expect(calls).toEqual([]);
      expect(speech?.status).toBe("skip");
    });

    it("does not queue a render on a server that does not answer", async () => {
      const { calls, speech } = await deep(hears(""), false);
      expect(calls).toEqual([]);
      expect(speech?.status).toBe("skip");
    });

    it("runs only on request", async () => {
      const ids = (await diagnose(makeEnv())).map((o) => o.id);
      expect(ids).not.toContain("speech");
    });

    it("does not count an empty transcript as heard", () => {
      expect(heardPhrase("")).toBe(false);
    });

    it("counts each heard word once", () => {
      expect(heardPhrase("the quick brown fox")).toBe(false);
      expect(heardPhrase("quick brown fox jumps")).toBe(false);
      expect(heardPhrase("The quick brown fox jumps over the lazy dog.")).toBe(
        true,
      );
    });
  });

  describe("mcp", () => {
    const withMcp = (overrides: Partial<DoctorEnv>) =>
      find(makeEnv({ exists: () => true, ...overrides }), "mcp");

    it("warns about a file that chat cannot read", async () => {
      const mcp = await withMcp({
        mcpServers: async () => ({ ok: false, message: "JSON Parse error" }),
      });
      expect(mcp?.status).toBe("warn");
      expect(mcp?.detail).toContain("JSON Parse error");
    });

    it("names each server that cannot start", async () => {
      const mcp = await withMcp({
        which: (bin, searchPath) =>
          bin === "gone" || (bin === "own" && searchPath !== "/own/bin")
            ? null
            : `/bin/${bin}`,
        mcpServers: async () => ({
          ok: true,
          value: {
            a: { command: "gone" },
            b: {},
            c: { url: "http://localhost:1/mcp" },
            d: { command: "own", env: { PATH: "/own/bin" } },
          },
        }),
      });
      expect(mcp?.status).toBe("warn");
      expect(mcp?.detail).toBe(
        "a: gone not found; b: needs a command or a url",
      );
    });
  });
});
