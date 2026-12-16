import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LABEL,
  launchAgent,
  servicePath,
  stopService,
  uninstallService,
  validateServiceAuth,
} from "./service.js";

describe("servicePath", () => {
  it("strips transient session paths and deduplicates", () => {
    const raw = [
      "/opt/homebrew/bin",
      "/Users/me/repo/node_modules/.bin",
      "/Users/me/.claude/shims",
      "/tmp/bun-123",
      "/private/var/folders/ab/cd/T/x",
      "/usr/local/bin",
      "/opt/homebrew/bin",
      "",
    ].join(":");
    expect(servicePath(raw, "/Users/me")).toBe(
      "/opt/homebrew/bin:/usr/local/bin",
    );
  });
});

describe("launchAgent", () => {
  it("renders a valid launchd plist with XML-escaped values", () => {
    const plist = launchAgent({
      uv: "/opt/homebrew/bin/uv",
      repo: "/Users/me/dev/yappr",
      path: "/opt/homebrew/bin:/usr/bin",
      log: "/Users/me/.yappr/yappr.log",
    });
    expect(plist).toContain(`<key>Label</key><string>${LABEL}</string>`);
    expect(plist).toContain(
      "<array><string>/opt/homebrew/bin/uv</string><string>--project</string><string>python</string><string>run</string><string>python</string><string>python/server.py</string></array>",
    );
    expect(plist).toContain(
      "<key>WorkingDirectory</key><string>/Users/me/dev/yappr</string>",
    );
    expect(plist).toContain(
      "<key>StandardOutPath</key><string>/Users/me/.yappr/yappr.log</string>",
    );
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).toContain("<key>KeepAlive</key><true/>");
  });
});

describe("validateServiceAuth", () => {
  it("allows loopback hosts without an api_key", () => {
    expect(validateServiceAuth({ cli: {} }, {})).toBeUndefined();
    expect(
      validateServiceAuth({ cli: {}, host: "127.0.0.1" }, {}),
    ).toBeUndefined();
    expect(
      validateServiceAuth({ cli: {}, host: "0.0.0.0" }, { YAPPR_HOST: "::1" }),
    ).toBeUndefined();
  });

  it("blocks non-loopback host when neither config.toml nor .env sets api_key", () => {
    const err = validateServiceAuth({ cli: {}, host: "0.0.0.0" }, {});
    expect(err).toContain('host "0.0.0.0"');
    expect(err).toContain("api_key");
  });

  it("allows non-loopback host when api_key is in config.toml or .env", () => {
    expect(
      validateServiceAuth({ cli: {}, host: "0.0.0.0", apiKey: "s3cret" }, {}),
    ).toBeUndefined();
    expect(
      validateServiceAuth(
        { cli: {}, host: "0.0.0.0" },
        { YAPPR_API_KEY: "s3cret" },
      ),
    ).toBeUndefined();
  });
});

describe("stopService", () => {
  it("succeeds when service is already absent", () => {
    const r = stopService(
      "gui/501",
      (args) =>
        args[0] === "print"
          ? { exitCode: 113, stderr: 'Could not find service "local.yappr"' }
          : { exitCode: 3, stderr: "No such process" },
      () => {},
    );
    expect(r).toEqual({ ok: true });
  });

  it("propagates unexpected probe errors", () => {
    const r = stopService(
      "gui/501",
      (args) =>
        args[0] === "print"
          ? { exitCode: 1, stderr: "Operation not permitted" }
          : { exitCode: 0, stderr: "" },
      () => {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("Operation not permitted");
  });

  it("fails on polling exhaustion and uninstallService retains the plist", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "yappr-svc-"));
    const plist = path.join(dir, `${LABEL}.plist`);
    await Bun.write(plist, "<plist/>");
    const alwaysLoaded = () => ({ exitCode: 0, stderr: "" });
    const code = uninstallService(
      {
        home: dir,
        repo: dir,
        plist,
        target: "gui/501",
        log: path.join(dir, "yappr.log"),
      },
      alwaysLoaded,
      () => {},
    );
    expect(code).toBe(1);
    expect(existsSync(plist)).toBe(true);
  });
});
