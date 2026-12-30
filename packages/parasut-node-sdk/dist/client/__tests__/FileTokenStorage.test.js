import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { FileDpopKey } from '../DPoP.js';
import { FileTokenStorage } from '../FileTokenStorage.js';
import { OAuthManager } from '../OAuth.js';
/** Identity server that needs a DPoP proof, rotates refresh tokens and rejects a reused one. */
function rotatingServer(initial) {
    let current = initial;
    let calls = 0;
    const reject = (error, error_description) => new Response(JSON.stringify({ error, error_description }), { status: 400 });
    const fetchFn = (async (_url, init) => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 30));
        if (!(init?.headers)['DPoP'])
            return reject('invalid_dpop_proof', 'DPoP proof is missing');
        const used = new URLSearchParams(String(init?.body)).get('refresh_token');
        if (used !== current)
            return reject('invalid_grant', 'Token is not active');
        current = `r${calls}`;
        return new Response(JSON.stringify({ access_token: `a${calls}`, refresh_token: current, expires_in: 300, token_type: 'Bearer' }), { status: 200 });
    });
    return { fetchFn, calls: () => calls, issue: (t) => { current = t; } };
}
describe('FileTokenStorage shared by several processes', () => {
    let file;
    const expired = (refreshToken) => JSON.stringify({ accessToken: 'old', refreshToken, expiresAt: 0, tokenType: 'bearer' });
    const expire = async () => {
        const token = JSON.parse(await readFile(file, 'utf8'));
        await writeFile(file, JSON.stringify({ ...token, expiresAt: 0 }));
    };
    const manager = (fetchFn) => new OAuthManager({ clientId: 'c' }, { storage: new FileTokenStorage(file), fetch: fetchFn, dpopKey: new FileDpopKey(`${file}.pem`) });
    beforeEach(async () => {
        file = join(await mkdtemp(join(tmpdir(), 'parasut-')), 'token.json');
        await writeFile(file, expired('r0'));
    });
    it('uses the token another instance rotated', async () => {
        const server = rotatingServer('r0');
        const a = manager(server.fetchFn);
        const b = manager(server.fetchFn);
        expect(await a.getValidToken()).toBe('a1');
        expect(await b.getValidToken()).toBe('a1');
        await expire();
        expect(await b.getValidToken()).toBe('a2');
        await expire();
        expect(await a.getValidToken()).toBe('a3');
    });
    it('refreshes once when instances refresh at the same moment', async () => {
        const server = rotatingServer('r0');
        const tokens = await Promise.all([1, 2, 3, 4].map(() => manager(server.fetchFn).getValidToken()));
        expect(new Set(tokens)).toEqual(new Set(['a1']));
        expect(server.calls()).toBe(1);
    });
    it('picks up a new login without a restart', async () => {
        const server = rotatingServer('other');
        const a = manager(server.fetchFn);
        await expect(a.getValidToken()).rejects.toThrow();
        server.issue('fresh');
        await writeFile(file, expired('fresh'));
        expect(await a.getValidToken()).toMatch(/^a\d$/);
    });
});
//# sourceMappingURL=FileTokenStorage.test.js.map