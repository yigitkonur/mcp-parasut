/**
 * Tool Registry
 *
 * Registers all tools and dispatches tool calls to handlers.
 */
import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
/**
 * Re-imports ledger.js from disk and swaps it in. Used by the optional hot
 * reload (PARASUT_HOT_RELOAD=true) so changed ledger tools load without
 * restarting the MCP client. The query string bypasses Node's module cache;
 * shared modules (client, audit log) stay cached, so the session is kept.
 */
export declare function reloadLedger(): Promise<void>;
/**
 * Returns all registered tools.
 */
export declare function getAllTools(): Tool[];
/**
 * Handles a tool call by dispatching to the appropriate handler.
 */
export declare function handleToolCall(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
/**
 * Returns a summary of registered tools by category.
 */
export declare function getToolSummary(): Record<string, number>;
//# sourceMappingURL=index.d.ts.map