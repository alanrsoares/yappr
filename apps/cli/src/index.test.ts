import { describe, expect, it } from "bun:test";
import {
  extractStringFlags,
  positionalText,
  shouldOpenMenu,
  waitUntilHealthy,
} from "./index.js";

describe("extractStringFlags", () => {
  it("preserves numeric-looking string operands and leading zeros", () => {
    expect(
      extractStringFlags([
        "chat",
        "--model",
        "007",
        "--out=2026",
        "-v",
        "01",
        "-d=00",
        "-p",
        "123",
      ]),
    ).toEqual({
      model: "007",
      out: "2026",
      voice: "01",
      device: "00",
      provider: "123",
    });
  });

  it("stops scanning flags at --", () => {
    expect(
      extractStringFlags(["speak", "-v", "007", "--", "--model", "999"]),
    ).toEqual({ voice: "007" });
  });
});

describe("extractStringFlags for book", () => {
  it("preserves numeric-looking --ref, --ref-text and --design operands", () => {
    expect(
      extractStringFlags([
        "book",
        "a.md",
        "--ref",
        "01",
        "--ref-text",
        "123",
        "--design=7",
      ]),
    ).toEqual({ ref: "01", refText: "123", design: "7" });
  });
});

describe("positionalText", () => {
  it("appends literal arguments passed after --", () => {
    expect(positionalText([], { "--": ["--hello", "world"] })).toBe(
      "--hello world",
    );
    expect(positionalText(["say"], { "--": ["--loudly"] })).toBe(
      "say --loudly",
    );
    expect(positionalText([], {})).toBe("");
  });
});

describe("shouldOpenMenu", () => {
  it.each([
    ["interactive local terminal", [], {}, true, true, true],
    ["arguments present", ["doctor"], {}, true, true, false],
    ["stdin not a TTY", [], {}, false, true, false],
    ["stdout not a TTY", [], {}, true, false, false],
    ["CI=true", [], { CI: "true" }, true, true, false],
    ["CI=1", [], { CI: "1" }, true, true, false],
    ["CI=false", [], { CI: "false" }, true, true, true],
    ["CI=0", [], { CI: "0" }, true, true, true],
  ])("%s → %s", (_, args, env, stdinTty, stdoutTty, expected) => {
    expect(shouldOpenMenu(args, env, stdinTty, stdoutTty)).toBe(expected);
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
