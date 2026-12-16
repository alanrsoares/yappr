import { describe, expect, it } from "bun:test";
import {
  checks,
  type DoctorEnv,
  exitCode,
  plistValue,
  report,
  runChecks,
} from "./doctor.js";
import { launchAgent } from "./service.js";

function makeEnv(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  const repo = "/Users/me/dev/yappr";
  const plist = "/Users/me/Library/LaunchAgents/local.yappr.plist";
  const plistContent = launchAgent({
    uv: "/opt/homebrew/bin/uv",
    repo,
    path: "/opt/homebrew/bin:/usr/bin",
    log: "/Users/me/.yappr/yappr.log",
  });
  return {
    platform: "darwin",
    paths: {
      home: "/Users/me",
      repo,
      plist,
      target: "gui/501",
      log: "/Users/me/.yappr/yappr.log",
    },
    env: {},
    which: (bin) => `/opt/homebrew/bin/${bin}`,
    exists: (p) => p === `${repo}/python/.venv` || p === plist,
    isExecutable: (p) => p === `${repo}/python/.venv/bin/python`,
    readFile: (p) => (p === plist ? plistContent : ""),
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
    checkLaunchctl: () => true,
    checkOllama: async () => true,
    hasPythonModule: () => true,
    ...overrides,
  };
}

describe("plistValue", () => {
  it("reads XML-escaped values by key", () => {
    const raw = "<key>WorkingDirectory</key><string>/a/b&amp;c</string>";
    expect(plistValue(raw, "WorkingDirectory")).toBe("/a/b&c");
    expect(plistValue(raw, "Missing")).toBeUndefined();
  });
});

describe("doctor", () => {
  it("reports healthy when all checks pass", async () => {
    const outcomes = await runChecks(checks(makeEnv()));
    expect(exitCode(outcomes)).toBe(0);
    const out = report(outcomes);
    expect(out).toContain("Healthy");
    expect(out).toContain("kokoro");
    expect(out).toContain("skipped: mcp");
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
          checkOllama: async () => false,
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

  it("skips launchd service on linux", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({ platform: "linux", exists: (p) => p.endsWith(".venv") }),
      ),
    );
    expect(outcomes.find((o) => o.id === "service")?.status).toBe("skip");
    expect(exitCode(outcomes)).toBe(0);
  });

  it("fails python check when configured backend extra is missing", async () => {
    const outcomes = await runChecks(
      checks(
        makeEnv({
          loadConfig: async () => ({
            ok: true,
            value: { cli: {}, ttsBackend: "qwen3" },
          }),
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
    const repo = "/Users/me/dev/yappr";
    const outcomes = await runChecks(
      checks(
        makeEnv({
          readFile: (p) =>
            p === `${repo}/.env` ? "YAPPR_TTS_BACKEND=pocket\n" : "",
          hasPythonModule: () => false,
        }),
      ),
    );
    expect(exitCode(outcomes)).toBe(1);
    const py = outcomes.find((o) => o.id === "python");
    expect(py?.status).toBe("fail");
    expect(py?.detail).toContain("missing extra: pocket");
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
});
