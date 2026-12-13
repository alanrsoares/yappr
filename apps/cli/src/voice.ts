import { markdownToNarrationText } from "@yappr/lib/narration-text";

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

/**
 * Speak sentences in order, synthesizing each one as soon as it is pushed, so
 * sentence N+1 renders while sentence N plays. `drain` resolves when playback
 * ends and rejects with the first failure.
 */
export function speechQueue<A>(
  synthesize: (text: string) => Promise<A>,
  play: (audio: A) => Promise<void>,
) {
  let playing: Promise<void> = Promise.resolve();
  return {
    push(text: string) {
      const audio = synthesize(text);
      playing = playing.then(() => audio).then(play);
      // Handled here so a failure waits for drain instead of going unhandled.
      playing.catch(() => {});
    },
    drain: () => playing,
  };
}

interface VoiceSessionOptions<A> {
  /** Resolves true on Enter, false on EOF (Ctrl+D). */
  waitForEnter: () => Promise<boolean>;
  /** Record and transcribe one utterance; empty when nothing was heard. */
  listen: () => Promise<string>;
  /** Show the reply as it streams (calling `onUpdate` with the text so far) and return its full text. */
  ask: (
    prompt: string,
    options: Pick<ChatOptions, "messages" | "systemPrompts" | "onUpdate">,
  ) => Promise<string>;
  synthesize: (text: string) => Promise<A>;
  play: (audio: A) => Promise<void>;
  log?: (line: string) => void;
}

/**
 * Push-to-talk loop until EOF: listen, reply with the conversation so far, and
 * speak the reply as plain prose sentence by sentence while it streams. Any
 * failure ends the session.
 */
export async function voiceSession<A>({
  waitForEnter,
  listen,
  ask,
  synthesize,
  play,
  log = console.log,
}: VoiceSessionOptions<A>): Promise<void> {
  const history: ChatMessage[] = [];
  for (;;) {
    log("\nPress Enter to talk (Ctrl+D to quit).");
    if (!(await waitForEnter())) return;
    const heard = await listen();
    if (!heard) {
      log("(heard nothing)");
      continue;
    }
    log(`you: ${heard}`);
    const queue = speechQueue(synthesize, play);
    const sentences = sentenceSplitter((s) => {
      const narration = markdownToNarrationText(s);
      if (narration) queue.push(narration);
    });
    const reply = await ask(heard, {
      messages: [...history],
      systemPrompts: [VOICE_SYSTEM_PROMPT],
      onUpdate: sentences.update,
    });
    sentences.flush(reply);
    history.push(
      { role: "user", content: heard },
      { role: "assistant", content: reply },
    );
    await queue.drain();
  }
}
