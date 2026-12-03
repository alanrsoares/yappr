import type { TurnTelemetry } from "@yappr/lib/telemetry";
import type { VoiceReference } from "@yappr/sdk/schemas";

import type { ChatRuntime } from "./services/yappr/chat/runtime.js";

export type ChatProvider = "ollama" | "openrouter";

export interface ChatMessage {
  role: string;
  content: string;
  /** Local filesystem paths to images to attach to this message. */
  images?: string[];
}

export interface SpeakOptions {
  voice?: string;
  speed?: number;
  play?: boolean;
  /** Voice-clone reference. Honoured only by cloning-capable backends. */
  reference?: VoiceReference;
}

export interface ChatOptions {
  provider?: ChatProvider;
  /** Model name for the selected provider. */
  model?: string;
  /** Ollama server base URL (e.g. http://localhost:11434). Only used when provider is ollama. */
  ollamaBaseUrl?: string;
  /** OpenRouter API key. Only used when provider is openrouter. */
  openrouterApiKey?: string;
  /** Path to MCP config JSON. */
  mcpConfigPath?: string;
  useTools?: boolean;
  onUpdate?: (content: string) => void;
  /** Prior conversation messages for multi-turn chat (user/assistant only; system use systemPrompts). */
  messages?: ChatMessage[];
  /** Image file paths to attach to the current user prompt (vision models). */
  images?: string[];
  /** System prompt(s) sent as system context. Prefer over putting system in messages. */
  systemPrompts?: string[];
  /** AbortController to cancel in-flight chat. */
  abortController?: AbortController;
  /** Called when an MCP tool call starts or ends (for UI status). */
  onToolCall?: (name: string, phase: "start" | "end") => void;
  /** Called once per turn with token + latency stats when the stream reports usage. */
  onTelemetry?: (telemetry: TurnTelemetry) => void;
  runtime?: ChatRuntime;
}
