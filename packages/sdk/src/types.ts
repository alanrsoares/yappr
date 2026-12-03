export type { McpConfig, McpServerConfig } from "./schemas.js";

export type TransportKind = "stdio" | "streamable-http" | "sse";

export interface ServerStatus {
  id: string;
  status: "[OK] Connected" | "[FAIL] Failed" | "[SKIP] Skipped";
  tools: number;
  message: string;
  transport?: TransportKind;
}
