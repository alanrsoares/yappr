import { resolveMcpConfigPath } from "@yappr/sdk/paths";

/**
 * Default MCP config path. Resolved via cascade:
 *   `YAPPR_MCP_CONFIG` env → `~/.config/yappr/mcp.json` → `~/.cursor/mcp.json` → neutral fallback.
 */
export const MCP_CONFIG_PATH = resolveMcpConfigPath();
