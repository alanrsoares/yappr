import { describe, expect, it } from "bun:test";
import { errAsync, isErr, isOk, okAsync } from "@onrails/result";
import type { ElevenLabsVoice } from "@yappr/sdk/speech";
import { persistedAsSent, saveVoice } from "./api.js";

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

describe("saveVoice", () => {
  const input = { name: "Ada", audio: new Blob(), transcript: "Hello there." };
  const down = () =>
    errAsync({ kind: "SpeechError" as const, message: "server down" });
  const add = () => okAsync({ voice_id: "v1", requires_verification: false });

  it("counts a voice as saved when only the check of it fails", async () => {
    const res = await saveVoice(input, {
      addVoice: add,
      listStudioVoices: down,
    });
    expect(isOk(res) && res.value.voice_id).toBe("v1");
  });

  it("fails when the server did not add it, or dropped its words", async () => {
    const refused = await saveVoice(input, {
      addVoice: down,
      listStudioVoices: () => okAsync({ voices: [saved] }),
    });
    expect(isErr(refused) && refused.error.message).toBe("server down");
    const dropped = await saveVoice(input, {
      addVoice: add,
      listStudioVoices: () =>
        okAsync({ voices: [{ ...saved, transcript: undefined }] }),
    });
    expect(isErr(dropped) && dropped.error.message).toContain(
      "did not store the submitted fields",
    );
  });
});
