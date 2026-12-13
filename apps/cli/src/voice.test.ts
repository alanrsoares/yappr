import { describe, expect, it } from "bun:test";

import type { ChatOptions } from "./services/yappr/chat/session.js";
import { sentenceSplitter, speechQueue, voiceSession } from "./voice.js";

/** Scripted session: one Enter per utterance, then EOF. Replies stream in two halves. */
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
        const reply = replies[asked.length - 1] ?? "";
        options.onUpdate?.(reply.slice(0, Math.ceil(reply.length / 2)));
        options.onUpdate?.(reply);
        return reply;
      },
      synthesize: async (text) => text,
      play: async (text) => {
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

  it("speaks the reply sentence by sentence as plain prose, quiet on an empty reply", async () => {
    const s = script(["a", "b"], ["**Bold** reply. Second one!", ""]);
    await s.run();
    expect(s.spoken).toEqual(["Bold reply.", "Second one!"]);
  });

  it("ends the session when a step fails", async () => {
    const r = voiceSession({
      waitForEnter: async () => true,
      listen: async () => {
        throw new Error("mic gone");
      },
      ask: async () => "",
      synthesize: async () => "",
      play: async () => {},
      log: () => {},
    });
    await expect(r).rejects.toThrow("mic gone");
  });
});

describe("sentenceSplitter", () => {
  it("emits each sentence once it ends, and the rest on flush", () => {
    const out: string[] = [];
    const split = sentenceSplitter((s) => out.push(s));
    split.update("Hi there. It costs 3.5");
    expect(out).toEqual(["Hi there."]);
    split.update('Hi there. It costs 3.5 dollars! "Really?" ');
    expect(out).toEqual(["Hi there.", "It costs 3.5 dollars!", '"Really?"']);
    split.flush('Hi there. It costs 3.5 dollars! "Really?" Yes');
    expect(out).toEqual([
      "Hi there.",
      "It costs 3.5 dollars!",
      '"Really?"',
      "Yes",
    ]);
  });

  it("speaks a long opening clause early, then waits for whole sentences", () => {
    const out: string[] = [];
    const split = sentenceSplitter((s) => out.push(s));
    split.update("Well, the short answer");
    expect(out).toEqual([]);
    split.update("Well, the short answer is yes, and the long one");
    expect(out).toEqual(["Well, the short answer is yes,"]);
    split.update(
      "Well, the short answer is yes, and the long one takes a while. Then, more, and more",
    );
    expect(out).toEqual([
      "Well, the short answer is yes,",
      "and the long one takes a while.",
    ]);
  });

  it("never splits a clause once a sentence has been spoken", () => {
    const out: string[] = [];
    const split = sentenceSplitter((s) => out.push(s));
    split.update("Done. Now the second sentence goes on, and on");
    expect(out).toEqual(["Done."]);
  });
});

describe("speechQueue", () => {
  it("synthesizes ahead but plays in order", async () => {
    const events: string[] = [];
    let release = () => {};
    const firstPlayback = new Promise<void>((r) => {
      release = r;
    });
    const q = speechQueue(
      async (t: string) => {
        events.push(`synth ${t}`);
        return t;
      },
      async (t) => {
        events.push(`play ${t}`);
        if (t === "one") await firstPlayback;
      },
    );
    q.push("one");
    q.push("two");
    await Bun.sleep(0);
    expect(events).toEqual(["synth one", "synth two", "play one"]);
    release();
    await q.drain();
    expect(events.at(-1)).toBe("play two");
  });

  it("drain rejects with a synthesis failure and plays nothing after it", async () => {
    const played: string[] = [];
    const q = speechQueue(
      async (t: string) => {
        if (t === "bad") throw new Error("synth failed");
        return t;
      },
      async (t) => {
        played.push(t);
      },
    );
    q.push("ok");
    q.push("bad");
    q.push("after");
    await expect(q.drain()).rejects.toThrow("synth failed");
    expect(played).toEqual(["ok"]);
  });
});
