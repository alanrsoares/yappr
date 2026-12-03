import { markdownToNarrationText } from "@yappr/lib/narration-text";

import type {
  ChatMessage,
  ChatOptions,
} from "./services/yappr/chat/session.js";

const VOICE_SYSTEM_PROMPT =
  "You are a voice assistant. Your replies are spoken aloud: answer in a few short sentences of plain prose, with no markdown, lists, or code blocks.";

interface VoiceSessionOptions {
  /** Resolves true on Enter, false on EOF (Ctrl+D). */
  waitForEnter: () => Promise<boolean>;
  /** Record and transcribe one utterance; empty when nothing was heard. */
  listen: () => Promise<string>;
  /** Show the reply as it streams and return its full text. */
  ask: (
    prompt: string,
    options: Pick<ChatOptions, "messages" | "systemPrompts">,
  ) => Promise<string>;
  speak: (text: string) => Promise<void>;
  log?: (line: string) => void;
}

/**
 * Push-to-talk loop until EOF: listen, reply with the conversation so far,
 * then speak the reply as plain prose. Any failure ends the session.
 */
export async function voiceSession({
  waitForEnter,
  listen,
  ask,
  speak,
  log = console.log,
}: VoiceSessionOptions): Promise<void> {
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
    const reply = await ask(heard, {
      messages: [...history],
      systemPrompts: [VOICE_SYSTEM_PROMPT],
    });
    history.push(
      { role: "user", content: heard },
      { role: "assistant", content: reply },
    );
    const narration = markdownToNarrationText(reply);
    if (narration) await speak(narration);
  }
}
