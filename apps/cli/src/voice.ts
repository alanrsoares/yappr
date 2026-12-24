import { markdownToNarrationText } from "@yappr/lib/narration-text";
import { STREAM_SAMPLE_RATE } from "@yappr/sdk/speech";

import type {
  ChatMessage,
  ChatOptions,
} from "./services/yappr/chat/session.js";

const VOICE_SYSTEM_PROMPT =
  "You are a voice assistant. Your replies are spoken aloud: answer in a few short sentences of plain prose, with no markdown, lists, or code blocks.";

/** End of a sentence: terminal punctuation, optional closing quote/bracket, then whitespace. */
const SENTENCE_END = /[.!?…]+["'”’)\]]*\s+/g;
/** End of a clause: a comma, semicolon, colon or dash, then whitespace. */
const CLAUSE_END = /(?:[,;:—]|--)\s+/g;
/** A first clause shorter than this is not worth speaking on its own. */
const MIN_FIRST_CLAUSE = 18;

/**
 * Cut a growing text into complete sentences. `update` takes the whole text so far
 * and emits each newly completed sentence; `flush` emits the rest at the end.
 * Until the first chunk is out, a finished clause also counts, so speech starts
 * sooner on a long opening sentence. Later chunks wait for whole sentences: they
 * render while earlier ones play, and a clause split costs prosody.
 * shortcut: abbreviations like "e.g. " also split, which only changes prosody.
 */
export function sentenceSplitter(emit: (sentence: string) => void) {
  let done = 0;
  const send = (s: string) => {
    if (s.trim()) emit(s.trim());
  };
  const firstClauseEnd = (pending: string) => {
    for (const m of pending.matchAll(CLAUSE_END))
      if (m.index >= MIN_FIRST_CLAUSE) return m.index + m[0].length;
    return 0;
  };
  return {
    update(text: string) {
      const start = done;
      for (const m of text.slice(start).matchAll(SENTENCE_END)) {
        const end = start + m.index + m[0].length;
        send(text.slice(done, end));
        done = end;
      }
      if (done === 0) {
        done = firstClauseEnd(text);
        send(text.slice(0, done));
      }
    },
    flush(text: string) {
      send(text.slice(done));
      done = text.length;
    },
  };
}

/** Seconds of audio in `bytes` of 16-bit mono PCM. */
const seconds = (bytes: number) => bytes / 2 / STREAM_SAMPLE_RATE;
/** Audio to have in hand before a sentence starts, so that a slow piece leaves no gap. */
const HOLD_S = 1;

/**
 * Pass a sentence on once it can play to its end without a gap: when enough of it is
 * here and it renders faster than it plays. On a slower engine that is the whole sentence.
 */
export async function* steady(
  pieces: AsyncIterable<Uint8Array>,
  now = () => performance.now() / 1000,
) {
  const held: Uint8Array[] = [];
  let bytes = 0;
  let first: { at: number; bytes: number } | undefined;
  let flowing = false;
  for await (const piece of pieces) {
    if (flowing) {
      yield piece;
      continue;
    }
    held.push(piece);
    bytes += piece.length;
    first ??= { at: now(), bytes };
    flowing =
      seconds(bytes) >= HOLD_S &&
      seconds(bytes - first.bytes) > now() - first.at;
    if (flowing) yield* held;
  }
  if (!flowing) yield* held;
}

/**
 * Speak sentences in order as one stream of audio. The server renders one request at a
 * time, so each sentence is asked for when the one before it has arrived, while that one
 * still plays. `drain` resolves when playback ends and rejects with the first failure.
 */
export function speechQueue(
  synthesize: (text: string) => AsyncIterable<Uint8Array>,
  play: (audio: AsyncIterable<Uint8Array>) => Promise<void>,
) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  // Unbounded: an unread response would keep the server's turn until it has played.
  const audio = new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller;
    },
  });
  const playing = play(audio);
  // Handled here so a failure waits for drain instead of going unhandled.
  playing.catch(() => {});
  let arrived: Promise<void> = Promise.resolve();
  return {
    push(text: string) {
      arrived = arrived.then(async () => {
        for await (const piece of steady(synthesize(text))) out.enqueue(piece);
      });
      arrived.catch((e: unknown) => out.error(e));
    },
    drain() {
      // Closing also throws once a stopped player has cancelled the audio.
      arrived.then(() => out.close()).catch(() => {});
      return playing;
    },
  };
}

interface VoiceSessionOptions {
  /** Resolves true on Enter, false on EOF (Ctrl+D). Calls share one pending key press. */
  waitForEnter: () => Promise<boolean>;
  /** Record and transcribe one utterance; empty when nothing was heard. */
  listen: () => Promise<string>;
  /** Show the reply as it streams (calling `onUpdate` with the text so far) and return its full text. */
  ask: (
    prompt: string,
    options: Pick<
      ChatOptions,
      "messages" | "systemPrompts" | "onUpdate" | "abortController"
    >,
  ) => Promise<string>;
  /** One sentence as 16-bit mono PCM at `STREAM_SAMPLE_RATE`, while it renders. */
  synthesize: (text: string, signal: AbortSignal) => AsyncIterable<Uint8Array>;
  /** Play audio while it arrives; ends at once when `signal` aborts. */
  play: (
    audio: AsyncIterable<Uint8Array>,
    signal: AbortSignal,
  ) => Promise<void>;
  log?: (line: string) => void;
}

/**
 * Push-to-talk loop until EOF: listen, reply with the conversation so far, and
 * speak the reply as plain prose sentence by sentence while it streams. Enter
 * during a reply stops it and listens again. Any failure ends the session.
 */
export async function voiceSession({
  waitForEnter,
  listen,
  ask,
  synthesize,
  play,
  log = console.log,
}: VoiceSessionOptions): Promise<void> {
  const history: ChatMessage[] = [];

  /** Reply to `heard`, aloud. Resolves true when Enter cut the reply short. */
  async function reply(heard: string) {
    const stop = new AbortController();
    const { signal } = stop;
    let said = "";
    const answer = async () => {
      const queue = speechQueue(
        (text) => synthesize(text, signal),
        (audio) => play(audio, signal),
      );
      const sentences = sentenceSplitter((s) => {
        const narration = markdownToNarrationText(s);
        if (narration) queue.push(narration);
      });
      try {
        const full = await ask(heard, {
          messages: [...history],
          systemPrompts: [VOICE_SYSTEM_PROMPT],
          abortController: stop,
          onUpdate: (text) => {
            if (signal.aborted) return;
            said = text;
            sentences.update(text);
          },
        });
        if (signal.aborted) return;
        said = full;
        sentences.flush(full);
      } finally {
        // Also after a stop: it ends the audio, so nothing waits for more.
        await queue.drain();
      }
    };
    const answered = answer();
    // A stopped answer can still fail, and by then nobody waits for it.
    answered.catch(() => {});
    const stopped = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    void waitForEnter().then((entered) => entered && stop.abort());
    await Promise.race([answered, stopped]);
    history.push(
      { role: "user", content: heard },
      { role: "assistant", content: said.trim() || "(interrupted)" },
    );
    return signal.aborted;
  }

  let cutIn = false;
  for (;;) {
    if (!cutIn) {
      log("\nPress Enter to talk, or to cut in on a reply (Ctrl+D to quit).");
      if (!(await waitForEnter())) return;
    }
    cutIn = false;
    const heard = await listen();
    if (!heard) {
      log("(heard nothing)");
      continue;
    }
    log(`you: ${heard}`);
    cutIn = await reply(heard);
  }
}
