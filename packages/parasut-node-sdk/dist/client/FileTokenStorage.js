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
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
export class FileTokenStorage {
    filePath;
    cache;
    constructor(filePath) {
        if (!filePath) {
            throw new Error('FileTokenStorage requires a file path');
        }
        this.filePath = filePath;
    }
    async get() {
        if (this.cache !== undefined) {
            return this.cache;
        }
        try {
            const raw = await fs.readFile(this.filePath, 'utf8');
            const parsed = JSON.parse(raw);
            this.cache =
                typeof parsed.accessToken === 'string' || typeof parsed.refreshToken === 'string'
                    ? {
                        accessToken: parsed.accessToken ?? '',
                        refreshToken: parsed.refreshToken ?? '',
                        expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
                        tokenType: parsed.tokenType ?? 'bearer',
                    }
                    : null;
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                this.cache = null;
            }
            else {
                throw error;
            }
        }
        return this.cache;
    }
    async set(token) {
        await fs.mkdir(dirname(this.filePath), { recursive: true });
        // Write to a temp file and rename, so a crash never leaves a half-written file
        const tmpPath = `${this.filePath}.${process.pid}.tmp`;
        await fs.writeFile(tmpPath, JSON.stringify(token, null, 2), { mode: 0o600 });
        await fs.rename(tmpPath, this.filePath);
        this.cache = token;
    }
    async clear() {
        try {
            await fs.unlink(this.filePath);
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
        }
        this.cache = null;
    }
}
//# sourceMappingURL=FileTokenStorage.js.map