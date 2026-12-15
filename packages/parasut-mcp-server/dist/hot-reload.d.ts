/**
 * Optional hot reload for the ledger tools (PARASUT_HOT_RELOAD=true).
 *
 * Watches the compiled ledger.js. When a new build lands, the module is
 * re-imported and the client is told the tool list changed, so new or fixed
 * ledger tools work without restarting the MCP client. Only ledger.js is
 * reloaded; a change elsewhere (SDK, config, other tools) still needs a restart.
 */
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
export declare function watchLedger(server: Server): void;
//# sourceMappingURL=hot-reload.d.ts.map