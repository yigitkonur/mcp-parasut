/**
 * File-based Token Storage
 *
 * Persists OAuth tokens to a JSON file so they survive process restarts.
 *
 * This matters for servers that rotate refresh tokens (such as the new
 * Paraşüt identity server): each refresh returns a new refresh token and
 * the old one may stop working. Keeping only the token from the
 * environment would break authentication after the first restart.
 */
import type { OAuthToken, TokenStorage } from './OAuth.js';
export declare class FileTokenStorage implements TokenStorage {
    private readonly filePath;
    constructor(filePath: string);
    /**
     * Always reads the file. Another process (a second MCP server instance, or
     * the `login` command) may have rotated the token since the last call, and
     * reusing a rotated refresh token is rejected by the identity server.
     */
    get(): Promise<OAuthToken | null>;
    /**
     * Runs `fn` while holding a lock shared by every process using this file.
     * `mkdir` is atomic, so only one process can create the lock directory.
     */
    withLock<T>(fn: () => Promise<T>): Promise<T>;
    set(token: OAuthToken): Promise<void>;
    clear(): Promise<void>;
}
//# sourceMappingURL=FileTokenStorage.d.ts.map