import { describe, expect, it } from "bun:test";

import { promptAndStdin, textOrStdin } from "./text-input.js";

const piped = (s: string) => async () => s;
const never = () => new Promise<string>(() => {});

describe("textOrStdin", () => {
  it("uses the argument without reading stdin, so an open pipe cannot block it", async () => {
    expect(await textOrStdin("hi", never)).toBe("hi");
  });

  it.each([
    ["piped text", "from pipe", "from pipe"],
    ["nothing", "", ""],
  ])("falls back to stdin with %s", async (_, stdin, expected) => {
    expect(await textOrStdin("", piped(stdin))).toBe(expected);
  });
});

describe("promptAndStdin", () => {
  it.each([
    ["prompt and stdin", "review", "diff", "review\n\ndiff"],
    ["prompt only", "review", "", "review"],
    ["stdin only", "", "diff", "diff"],
    ["neither", "", "", ""],
  ])("joins %s", async (_, prompt, stdin, expected) => {
    expect(await promptAndStdin(prompt, piped(stdin))).toBe(expected);
  });
});
