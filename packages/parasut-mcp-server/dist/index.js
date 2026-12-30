#!/usr/bin/env node
/**
 * Paraşüt MCP Server
 *
 * Model Context Protocol server for Paraşüt API.
 * Provides AI-friendly tools for Turkish accounting and invoicing.
 *
 * Usage:
 *   npx @yigitkonur/parasut-mcp-server
 *
 * Environment Variables:
 *   PARASUT_COMPANY_ID    - Your company ID (required)
 *   PARASUT_CLIENT_ID     - OAuth client ID (required)
 *   PARASUT_CLIENT_SECRET - OAuth client secret (required)
 *   PARASUT_USERNAME      - Your username (required)
 *   PARASUT_PASSWORD      - Your password (required)
 *   PARASUT_BASE_URL      - API base URL (optional)
 *   PARASUT_TOKEN_URL     - OAuth token endpoint (optional)
 *   PARASUT_TOKEN_FILE    - Persisted token file (optional, see `login`)
 *
 * Public clients (no client secret) sign in once with:
 *   npx @yigitkonur/parasut-mcp-server login
 *   DEBUG                 - Enable debug logging (optional)
 */
import { startServer } from './server.js';
if (process.argv[2] === 'login') {
    // One-time PKCE sign-in for public clients: `parasut-mcp login [--manual]`
    import('./login.js')
        .then(({ runLogin }) => runLogin())
        .catch((error) => {
        console.error('Login failed:', error instanceof Error ? error.message : error);
        process.exit(1);
    });
}
else if (process.argv[2] === 'dpop-check') {
    // Checks the DPoP key without signing in: `parasut-mcp dpop-check`
    import('./dpop.js')
        .then(({ checkDpopKey }) => checkDpopKey())
        .catch((error) => {
        console.error('DPoP key check failed:', error instanceof Error ? error.message : error);
        process.exit(1);
    });
}
else {
    // Start the server
    startServer().catch((error) => {
        console.error('Failed to start Paraşüt MCP server:', error);
        process.exit(1);
    });
}
//# sourceMappingURL=index.js.map