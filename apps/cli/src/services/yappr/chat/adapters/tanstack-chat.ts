import {
  type ModelMessage,
  maxIterations,
  type SchemaInput,
  type Tool,
  type chat as tanstackChat,
} from "@tanstack/ai";

import type { ChatAdapter } from "../provider.js";

/**
 * Upper bound on agent-loop iterations (tool round-trips) per turn, so a model
 * that keeps calling tools can't run away.
 */
const MAX_TOOL_ITERATIONS = 8;

export interface ChatStreamRequest {
  messages: ModelMessage[];
  systemPrompts: readonly string[];
  tools: ReadonlyArray<Tool<SchemaInput, SchemaInput>>;
}

export type ChatStreamEvent =
  | { type: "delta"; text: string }
  | { type: "error"; message: string };

/** Run a `@tanstack/ai` chat stream and normalise its AG-UI chunks. */
export async function* streamTanstackChat(
  run: typeof tanstackChat,
  adapter: ChatAdapter,
  req: ChatStreamRequest,
): AsyncIterable<ChatStreamEvent> {
  const stream = run({
    adapter,
    messages: [...req.messages],
    threadId: "cli",
    ...(req.systemPrompts.length > 0 && {
      systemPrompts: [...req.systemPrompts],
    }),
    tools: [...req.tools],
    // Bounded agent loop only when tools are present; a tool-less turn stays single-shot.
    ...(req.tools.length > 0 && {
      agentLoopStrategy: maxIterations(MAX_TOOL_ITERATIONS),
    }),
  });

  for await (const chunk of stream) {
    if (chunk.type === "TEXT_MESSAGE_CONTENT") {
      const text = chunk.delta ?? "";
      if (text) yield { type: "delta", text };
    } else if (chunk.type === "RUN_ERROR") {
      yield {
        type: "error",
        message: chunk.error?.message ?? "Chat stream error",
      };
    }
  }
}
