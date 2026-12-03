import { describe, expect, it } from "bun:test";

import type { ChatOptions } from "./services/yappr/chat/session.js";
import { voiceSession } from "./voice.js";

/** Scripted session: one Enter per utterance, then EOF. */
function script(utterances: string[], replies: string[]) {
  const asked: { prompt: string; options: ChatOptions }[] = [];
  const spoken: string[] = [];
  let turn = 0;
  const run = () =>
    voiceSession({
      waitForEnter: async () => turn < utterances.length,
      listen: async () => utterances[turn++] ?? "",
      ask: async (prompt, options) => {
        asked.push({ prompt, options });
        return replies[asked.length - 1] ?? "";
      },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => {},
    });
  return { run, asked, spoken };
}

describe("voiceSession", () => {
  it("sends the conversation so far with each turn", async () => {
    const s = script(["hi", "and you?"], ["Hello.", "Fine."]);
    await s.run();
    expect(s.asked.map((a) => a.options.messages)).toEqual([
      [],
      [
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hello." },
      ],
    ]);
    expect(s.asked[0]?.options.systemPrompts?.[0]).toContain("voice assistant");
  });

  it("skips an empty utterance without asking", async () => {
    const s = script(["", "hi"], ["Hello."]);
    await s.run();
    expect(s.asked.map((a) => a.prompt)).toEqual(["hi"]);
  });

  it("speaks the reply as plain prose and stays quiet on an empty reply", async () => {
    const s = script(["a", "b"], ["**Bold** reply", ""]);
    await s.run();
    expect(s.spoken).toEqual(["Bold reply"]);
  });

  it("ends the session when a step fails", async () => {
    const r = voiceSession({
      waitForEnter: async () => true,
      listen: async () => {
        throw new Error("mic gone");
      },
      ask: async () => "",
      speak: async () => {},
      log: () => {},
    });
    await expect(r).rejects.toThrow("mic gone");
  });
});
