import { type ResultAsync, tryAsync } from "@onrails/result";
import { maxIterations, chat as tanstackChat } from "@tanstack/ai";
import { toError } from "@yappr/lib/result";
import type { ChatTool } from "@yappr/sdk/mcp";

import type { ChatProvider } from "./provider.js";

/**
 * Upper bound on agent-loop iterations (tool round-trips) per turn, so a model
 * that keeps calling tools can't run away.
 */
const MAX_TOOL_ITERATIONS = 8;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  /** MCP tools for this turn; none means a single-shot reply. */
  tools?: readonly ChatTool[];
  onUpdate?: (content: string) => void;
  /** Prior turns; system context goes in systemPrompts. */
  messages?: readonly ChatMessage[];
  systemPrompts?: readonly string[];
  /** Aborting it ends the turn, with the text so far. */
  abortController?: AbortController;
  /** The `@tanstack/ai` chat function; tests pass a fake. */
  run?: typeof tanstackChat;
}

/** One chat turn: stream the reply from a resolved provider, return the full text (null when empty). */
export function chat(
  provider: ChatProvider,
  prompt: string,
  {
    tools = [],
    onUpdate,
    messages = [],
    systemPrompts = [],
    abortController,
    run = tanstackChat,
  }: ChatOptions = {},
): ResultAsync<string | null, Error> {
  return tryAsync(async () => {
    const stream = run({
      adapter: provider.adapter,
      messages: [...messages, { role: "user", content: prompt }],
      threadId: "cli",
      // Failures come back as RUN_ERROR; the library would also print them, aborts included.
      debug: false,
      ...(systemPrompts.length > 0 && { systemPrompts: [...systemPrompts] }),
      tools: [...tools],
      ...(abortController && { abortController }),
      // Bounded agent loop only when tools are present; a tool-less turn stays single-shot.
      ...(tools.length > 0 && {
        agentLoopStrategy: maxIterations(MAX_TOOL_ITERATIONS),
      }),
    });
    let content = "";
    for await (const chunk of stream) {
      if (abortController?.signal.aborted) break;
      if (chunk.type === "TEXT_MESSAGE_CONTENT" && chunk.delta) {
        content += chunk.delta;
        onUpdate?.(content);
      } else if (chunk.type === "RUN_ERROR") {
        throw new Error(chunk.error?.message ?? "Chat stream error");
      }
    }
    return content || null;
  }, toError);
}
