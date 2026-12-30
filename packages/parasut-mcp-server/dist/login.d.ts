/**
 * `parasut-mcp login`
 *
 * One-time interactive sign-in for clients registered on the new Paraşüt
 * developer portal. These clients use the Authorization Code flow with PKCE
 * and, when registered as "public", have no client secret.
 *
 * Steps:
 * 1. Generate a PKCE verifier/challenge and a random `state`.
 * 2. Open the Paraşüt sign-in page in the browser.
 * 3. Catch the redirect on the loopback address (http://127.0.0.1/...).
 *    If the port cannot be opened, fall back to pasting the redirected URL.
 * 4. Exchange the code (+ verifier) for tokens and save them to the token file.
 *
 * Afterwards the MCP server reads the token file and refreshes it on its own.
 */
import { type DpopKey } from '@yigitkonur/parasut-node-sdk';
export interface LoginOptions {
    clientId: string;
    clientSecret?: string | undefined;
    redirectUri: string;
    authorizeUrl: string;
    tokenUrl: string;
    tokenFile: string;
    scope?: string | undefined;
    manual: boolean;
    /** Key for DPoP proofs; public clients need one (see dpop.ts) */
    dpopKey?: DpopKey | undefined;
    /** Overrides how the sign-in URL is opened (used by tests) */
    openBrowser?: ((url: string) => void) | undefined;
}
export declare function loadLoginOptions(argv?: string[]): LoginOptions;
export interface CallbackResult {
    code: string;
    state: string | null;
}
/**
 * Reads `code` and `state` from a redirect URL, or throws the OAuth error it carries.
 */
export declare function parseCallbackUrl(rawUrl: string, base?: string): CallbackResult;
export declare function runLogin(options?: LoginOptions): Promise<void>;
//# sourceMappingURL=login.d.ts.map