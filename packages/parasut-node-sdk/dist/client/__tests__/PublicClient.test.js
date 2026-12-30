import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OAuthManager, AuthCodeManager, MemoryTokenStorage, generatePkcePair, PARASUT_ID_TOKEN_URL, } from '../OAuth.js';
import { FileTokenStorage } from '../FileTokenStorage.js';
import { ParasutClient } from '../ParasutClient.js';
import { ParasutConfigError } from '../errors.js';
function tokenResponse(overrides = {}) {
    return vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
            access_token: 'new-access',
            refresh_token: 'rotated-refresh',
            expires_in: 7200,
            token_type: 'bearer',
            ...overrides,
        }),
    });
}
function bodyOf(mockFetch, call = 0) {
    const [, init] = mockFetch.mock.calls[call];
    return new URLSearchParams(init.body);
}
describe('Public client (no client secret)', () => {
    it('refreshes without sending client_secret', async () => {
        const mockFetch = tokenResponse();
        const oauth = new OAuthManager({ clientId: 'public-id', refreshToken: 'initial-refresh' }, { fetch: mockFetch, tokenUrl: PARASUT_ID_TOKEN_URL });
        expect(await oauth.getValidToken()).toBe('new-access');
        const [url] = mockFetch.mock.calls[0];
        expect(url).toBe(PARASUT_ID_TOKEN_URL);
        const body = bodyOf(mockFetch);
        expect(body.get('grant_type')).toBe('refresh_token');
        expect(body.get('client_id')).toBe('public-id');
        expect(body.get('refresh_token')).toBe('initial-refresh');
        expect(body.has('client_secret')).toBe(false);
    });
    it('still requires a client secret for the password grant', () => {
        expect(() => new OAuthManager({ clientId: 'id', username: 'u', password: 'p' })).toThrow(ParasutConfigError);
    });
    it('keeps the previous refresh token when the server does not return one', async () => {
        const storage = new MemoryTokenStorage();
        const mockFetch = tokenResponse({ refresh_token: undefined });
        const oauth = new OAuthManager({ clientId: 'public-id', refreshToken: 'keep-me' }, { fetch: mockFetch, storage });
        await oauth.getValidToken();
        expect((await storage.get())?.refreshToken).toBe('keep-me');
    });
    it('does not overwrite a token already in storage with the configured one', async () => {
        const stored = {
            accessToken: 'stored-access',
            refreshToken: 'stored-refresh',
            expiresAt: Date.now() + 3_600_000,
            tokenType: 'bearer',
        };
        const storage = new MemoryTokenStorage();
        await storage.set(stored);
        const mockFetch = tokenResponse();
        const oauth = new OAuthManager({ clientId: 'public-id', refreshToken: 'stale-env-refresh' }, { fetch: mockFetch, storage });
        expect(await oauth.getValidToken()).toBe('stored-access');
        expect(mockFetch).not.toHaveBeenCalled();
    });
    it('accepts a persistent storage as the only token source', async () => {
        const storage = new MemoryTokenStorage();
        await storage.set({ accessToken: '', refreshToken: 'from-file', expiresAt: 0, tokenType: 'bearer' });
        const mockFetch = tokenResponse();
        const oauth = new OAuthManager({ clientId: 'public-id' }, { fetch: mockFetch, storage });
        expect(await oauth.getValidToken()).toBe('new-access');
        expect(bodyOf(mockFetch).get('refresh_token')).toBe('from-file');
    });
});
describe('PKCE', () => {
    it('generates an S256 pair as described in RFC 7636', () => {
        const pair = generatePkcePair();
        expect(pair.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
        expect(pair.codeChallengeMethod).toBe('S256');
        const expected = createHash('sha256').update(pair.codeVerifier).digest('base64url');
        expect(pair.codeChallenge).toBe(expected);
    });
    it('generates a different verifier each time', () => {
        expect(generatePkcePair().codeVerifier).not.toBe(generatePkcePair().codeVerifier);
    });
    it('adds the challenge to the authorization URL and the verifier to the code exchange', async () => {
        const mockFetch = tokenResponse();
        const manager = new AuthCodeManager({
            clientId: 'public-id',
            redirectUri: 'http://127.0.0.1/oauth/callback',
            authorizeUrl: 'https://id.example.com/auth',
            tokenUrl: 'https://id.example.com/token',
            fetch: mockFetch,
        });
        const url = new URL(manager.getAuthorizationUrl('state-1', 'challenge-1'));
        expect(url.searchParams.get('code_challenge')).toBe('challenge-1');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(url.searchParams.get('state')).toBe('state-1');
        await manager.exchangeCode('code-1', 'verifier-1');
        const body = bodyOf(mockFetch);
        expect(body.get('grant_type')).toBe('authorization_code');
        expect(body.get('code_verifier')).toBe('verifier-1');
        expect(body.has('client_secret')).toBe(false);
    });
});
describe('FileTokenStorage', () => {
    it('returns null when the file does not exist and round-trips a token', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'parasut-token-'));
        try {
            const file = join(dir, 'nested', 'token.json');
            const storage = new FileTokenStorage(file);
            expect(await storage.get()).toBeNull();
            const token = { accessToken: 'a', refreshToken: 'r', expiresAt: 123, tokenType: 'bearer' };
            await storage.set(token);
            // A fresh instance reads it back from disk
            expect(await new FileTokenStorage(file).get()).toEqual(token);
            expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(token);
            await storage.clear();
            expect(await new FileTokenStorage(file).get()).toBeNull();
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
describe('ParasutClient with a public client', () => {
    it('sets up token refresh with clientId and refreshToken only', () => {
        const client = new ParasutClient({
            companyId: 1,
            credentials: { clientId: 'public-id' },
            refreshToken: 'r',
            tokenUrl: PARASUT_ID_TOKEN_URL,
        });
        expect(client.oauthManager).toBeDefined();
    });
});
//# sourceMappingURL=PublicClient.test.js.map