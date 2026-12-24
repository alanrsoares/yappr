import { afterAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { supervise, waitUntilHealthy } from "./serve.js";

const cwd = await mkdtemp(path.join(tmpdir(), "yappr-serve-"));
const file = (name: string) => path.join(cwd, name);
const sh = (script: string) => ({ cmd: ["sh", "-c", script], cwd });

/** A free port: nothing answers there until a test starts something. */
const freePort = () => {
  const probe = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(),
  });
  const { port } = probe;
  void probe.stop(true);
  return port;
};
const up = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => new Response("ok"),
});
afterAll(() => up.stop(true));

describe("supervise", () => {
  it("returns the exit code of the program", async () => {
    expect(await supervise(sh("exit 7"))).toBe(7);
  });

  it("does not start a companion that already answers", async () => {
    const code = await supervise(sh("exit 0"), {
      ...sh("touch started"),
      name: "breeze",
      url: up.url.origin,
    });
    expect(code).toBe(0);
    expect(existsSync(file("started"))).toBe(false);
  });

  it("starts the program anyway when the companion is not installed", async () => {
    const code = await supervise(sh("exit 5"), {
      ...sh("touch half-install"),
      name: "breeze",
      url: `http://127.0.0.1:${freePort()}`,
      missing: "no complete install",
    });
    expect(code).toBe(5);
    expect(existsSync(file("half-install"))).toBe(false);
  });

  it("stops at once, without the program, when the companion exits", async () => {
    const code = await supervise(sh("touch main-ran"), {
      ...sh("exit 3"),
      name: "breeze",
      url: `http://127.0.0.1:${freePort()}`,
    });
    expect(code).toBe(1);
    expect(existsSync(file("main-ran"))).toBe(false);
  });

  it("waits for the companion, then stops it when the program ends", async () => {
    const port = freePort();
    const server = `
      const s = Bun.serve({ port: ${port}, hostname: "127.0.0.1", fetch: () => new Response("ok") });
      process.on("SIGTERM", async () => { await Bun.write("stopped", ""); process.exit(0); });
    `;
    const code = await supervise(sh("touch after-companion"), {
      cmd: [process.execPath, "-e", server],
      cwd,
      name: "breeze",
      url: `http://127.0.0.1:${port}`,
    });
    expect(code).toBe(0);
    expect(existsSync(file("after-companion"))).toBe(true);
    expect(existsSync(file("stopped"))).toBe(true);
  });

  it("passes SIGTERM on and removes its handlers", async () => {
    const before = process.listenerCount("SIGTERM");
    const running = supervise(
      sh("trap 'exit 9' TERM; touch up; while :; do sleep 0.05; done"),
    );
    await waitUntilHealthy(async () => existsSync(file("up")), 5_000, 20);
    process.emit("SIGTERM");
    expect(await running).toBe(9);
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });
});

describe("waitUntilHealthy", () => {
  it("enforces the total deadline across slow health checks and caps sleep", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    let attempts = 0;
    const ok = await waitUntilHealthy(
      async () => {
        attempts++;
        clock += 400;
        return false;
      },
      1000,
      500,
      async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      () => clock,
    );
    expect(ok).toBe(false);
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([500]);
  });

  it("returns true as soon as health succeeds", async () => {
    let calls = 0;
    const ok = await waitUntilHealthy(
      async () => ++calls >= 2,
      5000,
      10,
      async () => {},
    );
    expect(ok).toBe(true);
    expect(calls).toBe(2);
  });
});
