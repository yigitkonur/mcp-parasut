/**
 * Optional hot reload for the ledger tools (PARASUT_HOT_RELOAD=true).
 *
 * Watches the compiled ledger.js. When a new build lands, the module is
 * re-imported and the client is told the tool list changed, so new or fixed
 * ledger tools work without restarting the MCP client. Only ledger.js is
 * reloaded; a change elsewhere (SDK, config, other tools) still needs a restart.
 */
import { watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { reloadLedger } from './tools/index.js';
export function watchLedger(server) {
    const toolsDir = join(dirname(fileURLToPath(import.meta.url)), 'tools');
    let timer;
    watch(toolsDir, (_event, file) => {
        if (file !== 'ledger.js')
            return;
        // A build writes the file in several steps; wait until it settles.
        clearTimeout(timer);
        timer = setTimeout(async () => {
            try {
                await reloadLedger();
                await server.sendToolListChanged();
                console.error('[hot-reload] ledger tools reloaded');
            }
            catch (error) {
                // Keep the old module if the new file is broken or half written.
                console.error('[hot-reload] reload failed, keeping previous version:', error);
            }
        }, 500);
    });
}
//# sourceMappingURL=hot-reload.js.map