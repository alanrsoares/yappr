import { describe, expect, it } from "bun:test";
import { STREAM_SAMPLE_RATE } from "@yappr/sdk/speech";

import type { ChatOptions } from "./services/yappr/chat/session.js";
import {
  sentenceSplitter,
  speechQueue,
  steady,
  voiceSession,
} from "./voice.js";

const encode = (text: string) => new TextEncoder().encode(text);
const never = () => new Promise<never>(() => {});

/** Synthesis whose audio is the text itself. */
async function* echo(text: string) {
  yield encode(text);
}

/** A player that records each piece of audio as text. */
const recorder =
  (spoken: string[]) => async (audio: AsyncIterable<Uint8Array>) => {
    for await (const piece of audio)
      spoken.push(new TextDecoder().decode(piece));
  };

/** Scripted session: one Enter per utterance, then EOF. Replies stream in two halves. */
function script(utterances: string[], replies: string[]) {
  const asked: { prompt: string; options: ChatOptions }[] = [];
  const spoken: string[] = [];
  let turn = 0;
  let replying = false;
  const run = () =>
    voiceSession({
      // Nobody presses Enter during a reply here.
      waitForEnter: () =>
        replying ? never() : Promise.resolve(turn < utterances.length),
      listen: async () => {
        const heard = utterances[turn++] ?? "";
        replying = heard !== "";
        return heard;
      },
      ask: async (prompt, options) => {
        asked.push({ prompt, options });
        const reply = replies[asked.length - 1] ?? "";
        options.onUpdate?.(reply.slice(0, Math.ceil(reply.length / 2)));
        options.onUpdate?.(reply);
        return reply;
      },
      synthesize: echo,
      play: async (audio) => {
        await recorder(spoken)(audio);
        replying = false;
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
      synthesize: echo,
      play: async () => {},
      log: () => {},
    });
    await expect(r).rejects.toThrow("mic gone");
  });

  it("stops the reply on Enter, listens at once and remembers what it had said", async () => {
    const enter: ((more: boolean) => void)[] = [];
    const logs: string[] = [];
    const asked: ChatOptions[] = [];
    const signals: AbortSignal[] = [];
    const heard = ["tell me a story", "stop"];
    const session = voiceSession({
      waitForEnter: () => new Promise((resolve) => enter.push(resolve)),
      listen: async () => heard.shift() ?? "",
      ask: async (_, options) => {
        asked.push(options);
        if (asked.length > 1) return "";
        options.onUpdate?.("Once upon a time. There was");
        // A provider that ignores the abort must not hold the session.
        return never();
      },
      synthesize: echo,
      play: async (_, signal) => {
        signals.push(signal);
        await never();
      },
      log: (line) => logs.push(line),
    });
    session.catch(() => {});
    enter.shift()?.(true);
    await Bun.sleep(1);
    expect(asked).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    enter.shift()?.(true);
    await Bun.sleep(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(asked[0]?.abortController?.signal.aborted).toBe(true);
    // It listened again without a second prompt to press Enter.
    expect(logs.filter((line) => line.includes("Press Enter"))).toHaveLength(1);
    expect(asked[1]?.messages).toEqual([
      { role: "user", content: "tell me a story" },
      { role: "assistant", content: "Once upon a time. There was" },
    ]);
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
  it("asks for the next sentence when the last one arrived, while that still plays", async () => {
    const events: string[] = [];
    const playback = Promise.withResolvers<void>();
    const q = speechQueue(
      async function* (text) {
        events.push(`ask ${text}`);
        yield encode(text);
        events.push(`end ${text}`);
      },
      async (audio) => {
        for await (const piece of audio) {
          events.push(`play ${new TextDecoder().decode(piece)}`);
          await playback.promise;
        }
      },
    );
    q.push("one");
    q.push("two");
    await Bun.sleep(1);
    expect(events).toEqual([
      "ask one",
      "end one",
      "play one",
      "ask two",
      "end two",
    ]);
    playback.resolve();
    await q.drain();
    expect(events.at(-1)).toBe("play two");
  });

  it("drain rejects with a synthesis failure and asks for nothing after it", async () => {
    const asked: string[] = [];
    const q = speechQueue(async function* (text) {
      asked.push(text);
      if (text === "bad") throw new Error("synth failed");
      yield encode(text);
    }, recorder([]));
    q.push("ok");
    q.push("bad");
    q.push("after");
    await expect(q.drain()).rejects.toThrow("synth failed");
    expect(asked).toEqual(["ok", "bad"]);
  });

  it("drain rejects with the failure of a player that quit early", async () => {
    const q = speechQueue(echo, async (audio) => {
      for await (const _ of audio) throw new Error("player died");
    });
    q.push("one");
    await Bun.sleep(1);
    await expect(q.drain()).rejects.toThrow("player died");
    // Room for an unhandled rejection to surface.
    await Bun.sleep(1);
  });

  it("drains when there was nothing to say", async () => {
    await speechQueue(echo, recorder([])).drain();
  });
});

describe("steady", () => {
  /** Half a second of audio at each of these moments; returns when each piece got out. */
  async function release(arrivals: number[]) {
    let clock = 0;
    const out: number[] = [];
    const pieces = async function* () {
      for (const at of arrivals) {
        clock = at;
        yield new Uint8Array(STREAM_SAMPLE_RATE);
      }
    };
    for await (const _ of steady(pieces(), () => clock)) out.push(clock);
    return out;
  }

  it("lets go after a second of audio from an engine that keeps up", async () => {
    expect(await release([0.5, 0.9, 1.3, 1.7])).toEqual([0.9, 0.9, 1.3, 1.7]);
  });

  it("keeps the whole sentence from an engine that is too slow", async () => {
    expect(await release([1, 2, 3, 4])).toEqual([4, 4, 4, 4]);
  });
});
