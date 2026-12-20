import { describe, expect, it } from "bun:test";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import { persistedAsSent } from "./api.js";

const saved: ElevenLabsVoice = {
  voice_id: "v1",
  name: "Ada",
  source: "cloned",
  transcript: "Hello there.",
  design: "Warm host",
};

describe("persistedAsSent", () => {
  it.each([
    ["fields match", [saved], {}, true],
    ["trimmed match", [saved], { transcript: " Hello there. " }, true],
    ["missing voice", [], {}, false],
    ["engine voice", [{ ...saved, source: "engine" as const }], {}, false],
    [
      "transcript dropped",
      [{ ...saved, transcript: "STT guess" }],
      { transcript: "Hello there." },
      false,
    ],
    [
      "design dropped",
      [{ ...saved, design: undefined }],
      { design: "Warm host" },
      false,
    ],
  ])("%s", (_, voices, input, expected) => {
    expect(persistedAsSent(voices, "v1", input)).toBe(expected);
  });
});
