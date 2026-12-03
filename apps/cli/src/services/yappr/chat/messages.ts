import type { ModelMessage } from "@tanstack/ai";

export interface ChatMessage {
  role: string;
  content: string;
}

/** Prior turns (system messages dropped; use systemPrompts) plus the new user prompt. */
export const buildChatModelMessages = (
  prompt: string,
  priorMessages: ChatMessage[],
): ModelMessage[] =>
  [
    ...priorMessages.filter((m) => m.role !== "system"),
    { role: "user", content: prompt },
  ].map((m) => ({
    role: m.role as ModelMessage["role"],
    content: m.content ?? "",
  }));
