import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localBreeze, localBreezeAddress, wantedBreeze } from "./breeze.js";

describe("localBreezeAddress", () => {
  it.each([
    ["http://[::1]:7860", "::1", "7860"],
    ["http://localhost", "localhost", "80"],
  ])("%s binds %s port %s", (url, host, port) => {
    expect(localBreezeAddress(url)).toEqual({ url, host, port });
  });

  it.each([["https://localhost:7860"], ["http://gpu-box:7860"], ["not-a-url"]])(
    "%s is not one that yappr can run",
    (url) => {
      expect(localBreezeAddress(url)).toBeNull();
    },
  );
});

it("wants a server only for the breeze engine with a breeze_url", () => {
  const settings = { cli: {}, url: "", host: "", sttDiarize: false };
  const breezeUrl = "http://127.0.0.1:7860";
  expect(
    wantedBreeze({ ...settings, ttsBackend: "breeze", breezeUrl })?.port,
  ).toBe("7860");
  expect(wantedBreeze({ ...settings, ttsBackend: "breeze" })).toBeNull();
  expect(
    wantedBreeze({ ...settings, ttsBackend: "kokoro", breezeUrl }),
  ).toBeNull();
});

it("counts as installed only when the dependencies went in", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "yappr-breeze-"));
  mkdirSync(path.join(dir, ".venv/bin"), { recursive: true });
  writeFileSync(path.join(dir, ".venv/bin/python"), "");
  expect(localBreeze(dir).isInstalled()).toBe(false);
  writeFileSync(path.join(dir, ".venv/.yappr-installed"), "");
  expect(localBreeze(dir).isInstalled()).toBe(true);
});
