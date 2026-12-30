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
/** A lock older than this belongs to a crashed process. */
const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 75_000;
export class FileTokenStorage {
    filePath;
    constructor(filePath) {
        if (!filePath) {
            throw new Error('FileTokenStorage requires a file path');
        }
        this.filePath = filePath;
    }
    /**
     * Always reads the file. Another process (a second MCP server instance, or
     * the `login` command) may have rotated the token since the last call, and
     * reusing a rotated refresh token is rejected by the identity server.
     */
    async get() {
        let raw;
        try {
            raw = await fs.readFile(this.filePath, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                return null;
            }
            throw error;
        }
        const parsed = JSON.parse(raw);
        if (typeof parsed.accessToken !== 'string' && typeof parsed.refreshToken !== 'string') {
            return null;
        }
        return {
            accessToken: parsed.accessToken ?? '',
            refreshToken: parsed.refreshToken ?? '',
            expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
            tokenType: parsed.tokenType ?? 'bearer',
        };
    }
    /**
     * Runs `fn` while holding a lock shared by every process using this file.
     * `mkdir` is atomic, so only one process can create the lock directory.
     */
    async withLock(fn) {
        const lockPath = `${this.filePath}.lock`;
        const deadline = Date.now() + LOCK_WAIT_MS;
        await fs.mkdir(dirname(this.filePath), { recursive: true });
        for (;;) {
            try {
                await fs.mkdir(lockPath);
                break;
            }
            catch (error) {
                const code = error.code;
                // Windows reports EPERM while another process is removing the directory
                if (code !== 'EEXIST' && code !== 'EPERM') {
                    throw error;
                }
                const age = await fs.stat(lockPath).then((s) => Date.now() - s.mtimeMs, () => 0);
                if (age > LOCK_STALE_MS) {
                    await fs.rm(lockPath, { recursive: true, force: true });
                    continue;
                }
                if (Date.now() > deadline) {
                    throw new Error(`Timed out waiting for the token lock: ${lockPath}`);
                }
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        }
        try {
            return await fn();
        }
        finally {
            await fs.rm(lockPath, { recursive: true, force: true });
        }
    }
    async set(token) {
        await fs.mkdir(dirname(this.filePath), { recursive: true });
        // Write to a temp file and rename, so a crash never leaves a half-written file
        const tmpPath = `${this.filePath}.${process.pid}.tmp`;
        await fs.writeFile(tmpPath, JSON.stringify(token, null, 2), { mode: 0o600 });
        await fs.rename(tmpPath, this.filePath);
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
    }
}
//# sourceMappingURL=FileTokenStorage.js.map