#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { isErr, type ResultAsync } from "@onrails/result";
import { markdownToNarrationText } from "@yappr/lib/narration-text";

import { chat, listVoices, recordAndTranscribe, speak } from "./services/yappr";
import type { ChatMessage, ChatOptions, ChatProvider } from "./types.js";

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    voice: { type: "string", short: "v" },
    speed: { type: "string", short: "s" },
    model: { type: "string", short: "m" },
    provider: { type: "string", short: "p" },
    device: { type: "string", short: "d" },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
});

const [command = "help", ...rest] = positionals;
const text = rest.join(" ");

const speakOptions = {
  voice: values.voice,
  speed: values.speed ? Number.parseFloat(values.speed) : undefined,
};

const PROVIDERS = new Set<ChatProvider>(["ollama", "openrouter"]);
const provider = (values.provider ?? "ollama") as ChatProvider;

const chatOptions: ChatOptions = {
  provider,
  model: values.model,
  ollamaBaseUrl: Bun.env.OLLAMA_HOST,
  openrouterApiKey: Bun.env.OPENROUTER_API_KEY,
};

const deviceIndex = values.device ? Number.parseInt(values.device, 10) : 0;

const VOICE_SYSTEM_PROMPT =
  "You are a voice assistant. Your replies are spoken aloud: answer in a few short sentences of plain prose, with no markdown, lists, or code blocks.";

const USAGE = `Yappr CLI (needs the inference server: bun run serve)

Usage:
  yappr speak "text"     Synthesize and play text [--voice af_sky] [--speed 1.0]
  yappr transcribe       Record from the mic until Enter, print the text [--device 0]
  yappr chat "prompt"    One-shot chat, streamed to stdout [--model] [--provider ollama|openrouter]
  yappr voice            Voice loop: talk, hear the reply, repeat (all flags above)
  yappr voices           List TTS voices

Env: OLLAMA_HOST, OPENROUTER_API_KEY, YAPPR_MCP_CONFIG`;

/** CLI edge: resolve the value or throw the error's message for the top-level handler. */
async function run<T>(ra: ResultAsync<T, { message: string }>): Promise<T> {
  const r = await ra;
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
}

const lines = console[Symbol.asyncIterator]();

/** Wait for Enter on stdin; false on EOF (Ctrl+D). */
const waitForEnter = async () => !(await lines.next()).done;

/** Record until Enter, then transcribe. */
async function listen(): Promise<string> {
  const stop = new AbortController();
  const transcript = run(
    recordAndTranscribe({ deviceIndex, recordSignal: stop.signal }),
  );
  console.log("🎤 Recording... press Enter to stop.");
  await waitForEnter();
  stop.abort();
  return transcript;
}

/** Stream a chat reply to stdout and return the full text. `history` marks a voice turn. */
async function ask(prompt: string, history?: ChatMessage[]) {
  let printed = 0;
  const reply = await run(
    chat(prompt, {
      ...chatOptions,
      messages: history ?? [],
      systemPrompts: history ? [VOICE_SYSTEM_PROMPT] : [],
      onUpdate: (content) => {
        process.stdout.write(content.slice(printed));
        printed = content.length;
      },
    }),
  );
  process.stdout.write("\n");
  return reply ?? "";
}

async function voiceLoop() {
  const history: ChatMessage[] = [];
  for (;;) {
    console.log("\nPress Enter to talk (Ctrl+D to quit).");
    if (!(await waitForEnter())) return;
    const heard = await listen();
    if (!heard) {
      console.log("(heard nothing)");
      continue;
    }
    console.log(`you: ${heard}`);
    const reply = await ask(heard, history);
    history.push(
      { role: "user", content: heard },
      { role: "assistant", content: reply },
    );
    const narration = markdownToNarrationText(reply);
    if (narration) await run(speak(narration, speakOptions));
  }
}

function requireText(usage: string): string {
  if (!text) throw new Error(`Usage: ${usage}`);
  return text;
}

const COMMANDS: Record<string, () => Promise<unknown>> = {
  speak: () => run(speak(requireText('yappr speak "text"'), speakOptions)),
  transcribe: () => listen().then((t) => console.log(t)),
  chat: () => ask(requireText('yappr chat "prompt"')),
  voice: voiceLoop,
  voices: () => run(listVoices()).then((v) => console.log(v.join("\n"))),
};

const handler = values.help ? undefined : COMMANDS[command];
if (!handler) {
  console.log(USAGE);
} else if (!PROVIDERS.has(provider)) {
  console.error(`Unknown --provider ${provider}. Use ollama or openrouter.`);
  process.exitCode = 1;
} else {
  await Promise.resolve()
    .then(handler)
    .catch((e: unknown) => {
      console.error("Error:", e instanceof Error ? e.message : String(e));
      process.exitCode = 1;
    });
}
process.exit();
