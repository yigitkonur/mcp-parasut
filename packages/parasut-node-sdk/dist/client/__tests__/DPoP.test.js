import { describe, it, expect, vi } from 'vitest';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDpopProof, dpopKeyThumbprint, FileDpopKey, WindowsTpmDpopKey } from '../DPoP.js';
import { OAuthManager, AuthCodeManager, PARASUT_ID_TOKEN_URL } from '../OAuth.js';
function decode(jwt) {
    const [h, p, s] = jwt.split('.');
    return {
        header: JSON.parse(Buffer.from(h, 'base64url').toString()),
        payload: JSON.parse(Buffer.from(p, 'base64url').toString()),
        signingInput: `${h}.${p}`,
        signature: Buffer.from(s, 'base64url'),
    };
}
async function withKey(fn) {
    const dir = await mkdtemp(join(tmpdir(), 'dpop-'));
    try {
        const file = join(dir, 'sub', 'key.pem');
        return await fn(new FileDpopKey(file), file);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}
function okResponse() {
    return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ access_token: 'a', refresh_token: 'r2', expires_in: 300, token_type: 'Bearer' }),
    };
}
describe('DPoP proof', () => {
    it('has the header and claims of RFC 9449 and a valid ES256 signature', async () => {
        await withKey(async (key) => {
            const jwt = await createDpopProof(key, 'post', 'https://id.example.com/token?x=1#y');
            const { header, payload, signingInput, signature } = decode(jwt);
            expect(header.typ).toBe('dpop+jwt');
            expect(header.alg).toBe('ES256');
            expect(header.jwk).toMatchObject({ kty: 'EC', crv: 'P-256' });
            expect(header.jwk.d).toBeUndefined(); // never the private part
            expect(payload.htm).toBe('POST');
            expect(payload.htu).toBe('https://id.example.com/token');
            expect(typeof payload.jti).toBe('string');
            expect(Math.abs(payload.iat - Date.now() / 1000)).toBeLessThan(5);
            expect(signature.length).toBe(64);
            const publicKey = createPublicKey({ key: header.jwk, format: 'jwk' });
            expect(verify('sha256', Buffer.from(signingInput), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)).toBe(true);
        });
    });
    it('uses a new jti every time and the nonce when given', async () => {
        await withKey(async (key) => {
            const a = decode(await createDpopProof(key, 'POST', 'https://id.example.com/token'));
            const b = decode(await createDpopProof(key, 'POST', 'https://id.example.com/token', 'n-1'));
            expect(a.payload.jti).not.toBe(b.payload.jti);
            expect(a.payload.nonce).toBeUndefined();
            expect(b.payload.nonce).toBe('n-1');
        });
    });
});
describe('FileDpopKey', () => {
    it('creates the key once and keeps using the same one', async () => {
        await withKey(async (key, file) => {
            const first = await dpopKeyThumbprint(key);
            const pem = await readFile(file, 'utf8');
            expect(pem).toContain('PRIVATE KEY');
            if (process.platform !== 'win32')
                expect((await stat(file)).mode & 0o777).toBe(0o600);
            const reopened = new FileDpopKey(file);
            expect(await dpopKeyThumbprint(reopened)).toBe(first);
            expect(await readFile(file, 'utf8')).toBe(pem);
        });
    });
});
describe('WindowsTpmDpopKey', () => {
    it('reads the CNG public blob and passes the data to sign', async () => {
        const x = Buffer.alloc(32, 1);
        const y = Buffer.alloc(32, 2);
        const blob = Buffer.concat([Buffer.from('ECS1'), Buffer.from([32, 0, 0, 0]), x, y]);
        const run = vi.fn(async (env) => env['PARASUT_DPOP_OP'] === 'public' ? blob.toString('base64') : Buffer.alloc(64, 7).toString('base64'));
        const key = new WindowsTpmDpopKey('test-key', run);
        expect(await key.publicJwk()).toEqual({ kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') });
        const sig = await key.sign(Buffer.from('hello'));
        expect(sig.length).toBe(64);
        const signCall = run.mock.calls.find((c) => c[0]['PARASUT_DPOP_OP'] === 'sign')[0];
        expect(signCall['PARASUT_DPOP_KEY_NAME']).toBe('test-key');
        expect(Buffer.from(signCall['PARASUT_DPOP_DATA'], 'base64').toString()).toBe('hello');
        await key.publicJwk();
        expect(run.mock.calls.filter((c) => c[0]['PARASUT_DPOP_OP'] === 'public')).toHaveLength(1); // cached
    });
});
describe('Token requests with DPoP', () => {
    it('sends a fresh proof on refresh', async () => {
        await withKey(async (key) => {
            const mockFetch = vi.fn().mockResolvedValue(okResponse());
            const oauth = new OAuthManager({ clientId: 'public-id', refreshToken: 'r1' }, { tokenUrl: PARASUT_ID_TOKEN_URL, fetch: mockFetch, dpopKey: key });
            await oauth.getValidToken();
            const [url, init] = mockFetch.mock.calls[0];
            const proof = init.headers['DPoP'];
            const { payload } = decode(proof);
            expect(url).toBe(PARASUT_ID_TOKEN_URL);
            expect(payload.htm).toBe('POST');
            expect(payload.htu).toBe(PARASUT_ID_TOKEN_URL);
        });
    });
    it('sends a proof on the code exchange', async () => {
        await withKey(async (key) => {
            const mockFetch = vi.fn().mockResolvedValue(okResponse());
            const manager = new AuthCodeManager({
                clientId: 'public-id',
                redirectUri: 'http://127.0.0.1/oauth/callback',
                tokenUrl: PARASUT_ID_TOKEN_URL,
                fetch: mockFetch,
                dpopKey: key,
            });
            await manager.exchangeCode('code', 'verifier');
            const [, init] = mockFetch.mock.calls[0];
            expect(init.headers['DPoP']).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
        });
    });
    it('repeats the request once with the nonce the server asks for', async () => {
        await withKey(async (key) => {
            const nonceError = {
                ok: false,
                status: 400,
                headers: new Headers({ 'DPoP-Nonce': 'server-nonce' }),
                clone() {
                    return { text: async () => JSON.stringify({ error: 'use_dpop_nonce' }) };
                },
            };
            const mockFetch = vi.fn().mockResolvedValueOnce(nonceError).mockResolvedValueOnce(okResponse());
            const oauth = new OAuthManager({ clientId: 'public-id', refreshToken: 'r1' }, { tokenUrl: PARASUT_ID_TOKEN_URL, fetch: mockFetch, dpopKey: key });
            await oauth.getValidToken();
            expect(mockFetch).toHaveBeenCalledTimes(2);
            const [, second] = mockFetch.mock.calls[1];
            expect(decode(second.headers['DPoP']).payload.nonce).toBe('server-nonce');
        });
    });
    it('sends no DPoP header without a key', async () => {
        const mockFetch = vi.fn().mockResolvedValue(okResponse());
        const oauth = new OAuthManager({ clientId: 'id', clientSecret: 'secret', refreshToken: 'r1' }, { tokenUrl: PARASUT_ID_TOKEN_URL, fetch: mockFetch });
        await oauth.getValidToken();
        const [, init] = mockFetch.mock.calls[0];
        expect(init.headers['DPoP']).toBeUndefined();
    });
});
//# sourceMappingURL=DPoP.test.js.map