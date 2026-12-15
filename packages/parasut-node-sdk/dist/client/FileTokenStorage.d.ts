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
    private cache;
    constructor(filePath: string);
    get(): Promise<OAuthToken | null>;
    set(token: OAuthToken): Promise<void>;
    clear(): Promise<void>;
}
//# sourceMappingURL=FileTokenStorage.d.ts.map