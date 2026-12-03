import { chat as tanstackChat } from "@tanstack/ai";
import { McpManager } from "@yappr/sdk/mcp";

/** The IO edges of a chat turn; tests pass fakes. */
export interface ChatRuntime {
  createMcpManager: () => Pick<
    McpManager,
    "loadConfigAndGetStatuses" | "getTanStackTools" | "close"
  >;
  tanstackChat: typeof tanstackChat;
}

export const defaultChatRuntime: ChatRuntime = {
  createMcpManager: () => new McpManager(),
  tanstackChat,
};
