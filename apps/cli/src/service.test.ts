import { describe, expect, it } from "bun:test";
import { LABEL, launchAgent, servicePath } from "./service.js";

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
