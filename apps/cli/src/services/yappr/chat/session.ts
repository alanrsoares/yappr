import { match } from "@onrails/pattern";
import { type ResultAsync, tryAsync } from "@onrails/result";
import { type TaggedError, toError } from "@yappr/lib/result";

import { MCP_CONFIG_PATH } from "../../../constants.js";
import {
  type ChatStreamRequest,
  streamTanstackChat,
} from "./adapters/tanstack-chat.js";
import { buildChatModelMessages, type ChatMessage } from "./messages.js";
import type { ChatProvider } from "./provider.js";
import { type ChatRuntime, defaultChatRuntime } from "./runtime.js";

export interface ChatOptions {
  useTools?: boolean;
  onUpdate?: (content: string) => void;
  /** Prior turns (user/assistant); system context goes in systemPrompts. */
  messages?: ChatMessage[];
  systemPrompts?: string[];
  runtime?: ChatRuntime;
}

/** One chat turn: load MCP tools, stream the reply from a resolved provider, return the full text. */
export function chat(
  provider: ChatProvider,
  prompt: string,
  {
    useTools = true,
    onUpdate,
    messages = [],
    systemPrompts = [],
    runtime = defaultChatRuntime,
  }: ChatOptions = {},
): ResultAsync<string | null, TaggedError<"McpError"> | Error> {
  const mcp = runtime.createMcpManager();
  return mcp.loadConfigAndGetStatuses(MCP_CONFIG_PATH).flatMap(() => {
    const req: ChatStreamRequest = {
      messages: buildChatModelMessages(prompt, messages),
      systemPrompts,
      tools: useTools ? mcp.getTanStackTools() : [],
    };
    return tryAsync(async () => {
      let content = "";
      try {
        for await (const event of streamTanstackChat(
          runtime.tanstackChat,
          provider.adapter,
          req,
        )) {
          match(event)
            .with({ type: "delta" }, (e) => {
              content += e.text;
              onUpdate?.(content);
            })
            .with({ type: "error" }, (e) => {
              throw new Error(e.message);
            })
            .exhaustive();
        }
        return content || null;
      } finally {
        await mcp.close();
      }
    }, toError);
  });
}
