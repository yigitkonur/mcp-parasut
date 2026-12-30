/**
 * OAuth Token Manager
 *
 * Handles OAuth2 authentication with password grant and token refresh.
 * Supports pluggable token storage for persistence.
 *
 * Both confidential clients (with a client secret) and public clients
 * (no client secret, PKCE-based; e.g. desktop apps registered on the new
 * Paraşüt developer portal) are supported. When no client secret is
 * configured, `client_secret` is simply omitted from token requests.
 */
import { createHash, randomBytes } from 'node:crypto';
import { ParasutAuthError, ParasutConfigError, ParasutNetworkError } from './errors.js';
import { getOrInitProxyDispatcher } from './HttpTransport.js';
import { createDpopProof } from './DPoP.js';
// ============================================================================
// Helpers
// ============================================================================
/**
 * Well-known token/authorize endpoints of the new Paraşüt identity server
 * (Keycloak-based). Used by clients registered on the new developer portal.
 */
export const PARASUT_ID_TOKEN_URL = 'https://id.parasut.com/realms/parasut/protocol/openid-connect/token';
export const PARASUT_ID_AUTHORIZE_URL = 'https://id.parasut.com/realms/parasut/protocol/openid-connect/auth';
/**
 * Adds `client_secret` to a token request body only when a secret exists.
 * Public clients must not send an empty secret.
 */
function withClientSecret(body, clientSecret) {
    if (clientSecret) {
        body.set('client_secret', clientSecret);
    }
    return body;
}
/**
 * Generates a PKCE code verifier and its S256 challenge (RFC 7636).
 */
export function generatePkcePair() {
    // 32 random bytes -> 43 base64url chars (the minimum allowed length)
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' };
}
// ============================================================================
// In-Memory Token Storage
// ============================================================================
export class MemoryTokenStorage {
    token = null;
    async get() {
        return this.token;
    }
    async set(token) {
        this.token = token;
    }
    async clear() {
        this.token = null;
    }
}
/**
 * Seeds the storage with configured tokens, unless it already holds a token.
 *
 * Refresh tokens rotate: every refresh returns a new one and may invalidate
 * the previous. A persistent storage therefore always has a fresher token than
 * the one in the environment, and must not be overwritten on startup.
 */
async function preloadToken(storage, token) {
    const existing = await storage.get();
    if (existing && (existing.accessToken || existing.refreshToken)) {
        return;
    }
    await storage.set(token);
}
/**
 * Sends a token request. With a DPoP key, a fresh proof goes in the `DPoP`
 * header; if the server answers `use_dpop_nonce`, the request is repeated once
 * with the nonce it sent (RFC 9449, section 8).
 */
async function sendTokenRequest(fetchFn, url, init, headers, dpopKey) {
    if (!dpopKey)
        return fetchFn(url, init);
    let nonce;
    for (let attempt = 0;; attempt++) {
        headers['DPoP'] = await createDpopProof(dpopKey, 'POST', url, nonce);
        const response = await fetchFn(url, { ...init, headers });
        const serverNonce = response.headers?.get?.('DPoP-Nonce') ?? undefined;
        if (attempt === 0 && response.status === 400 && serverNonce) {
            const text = await response.clone().text();
            if (text.includes('use_dpop_nonce')) {
                nonce = serverNonce;
                continue;
            }
        }
        return response;
    }
}
// ============================================================================
// OAuth Manager
// ============================================================================
export class OAuthManager {
    tokenUrl;
    credentials;
    storage;
    customFetch;
    fetchOptions;
    dpopKey;
    refreshPromise = null;
    initialTokenPromise;
    /**
     * Buffer time before token expiry to trigger refresh (60 seconds)
     */
    expiryBuffer = 60_000;
    constructor(credentials, options) {
        this.credentials = credentials;
        this.tokenUrl = options?.tokenUrl ?? 'https://api.parasut.com/oauth/token';
        this.storage = options?.storage ?? new MemoryTokenStorage();
        this.customFetch = options?.fetch;
        this.fetchOptions = options?.fetchOptions;
        this.dpopKey = options?.dpopKey;
        // Validate credentials
        if (!credentials.clientId) {
            throw new ParasutConfigError('clientId is required');
        }
        const hasInitialToken = Boolean(options?.refreshToken ||
            credentials.refreshToken ||
            options?.accessToken);
        // A persistent storage may already hold a token from a previous session
        const hasExternalStorage = options?.storage !== undefined;
        if (!hasInitialToken && !hasExternalStorage && (!credentials.username || !credentials.password)) {
            throw new ParasutConfigError('username and password are required');
        }
        // The password grant always needs a client secret
        if (!hasInitialToken && !hasExternalStorage && !credentials.clientSecret) {
            throw new ParasutConfigError('clientSecret is required for the password grant');
        }
        // Preload initial tokens into storage if provided
        const initialAccessToken = options?.accessToken;
        const initialRefreshToken = options?.refreshToken ?? credentials.refreshToken;
        if (initialAccessToken || initialRefreshToken) {
            const initialToken = {
                accessToken: initialAccessToken ?? '',
                refreshToken: initialRefreshToken ?? '',
                expiresAt: initialAccessToken
                    ? Date.now() + (options?.expiresIn ?? 7200) * 1000
                    : 0,
                tokenType: 'bearer',
            };
            this.initialTokenPromise = preloadToken(this.storage, initialToken);
        }
    }
    /**
     * Returns a valid access token, refreshing if necessary.
     * Handles concurrent refresh requests to prevent multiple refreshes.
     */
    async getValidToken() {
        if (this.initialTokenPromise) {
            await this.initialTokenPromise;
            this.initialTokenPromise = undefined;
        }
        // Check if we have a cached token
        const token = await this.storage.get();
        if (token && this.isTokenValid(token)) {
            return token.accessToken;
        }
        // If refresh is already in progress, wait for it
        if (this.refreshPromise) {
            const refreshedToken = await this.refreshPromise;
            return refreshedToken.accessToken;
        }
        // If we have a refresh token, try to refresh
        const refreshTokenToUse = token?.refreshToken || this.credentials.refreshToken;
        if (refreshTokenToUse) {
            try {
                const newToken = await this.refreshToken(refreshTokenToUse);
                return newToken.accessToken;
            }
            catch (error) {
                // If refresh fails, fall through to password grant ONLY if credentials are provided
                if (this.credentials.username && this.credentials.password) {
                    console.warn('Token refresh failed, attempting password grant');
                }
                else {
                    throw error;
                }
            }
        }
        // No valid token, perform password grant if credentials available
        if (!this.credentials.username || !this.credentials.password) {
            throw new ParasutAuthError([
                {
                    title: 'Authentication Failed',
                    detail: 'No valid token available and username/password credentials were not provided for password grant.',
                },
            ]);
        }
        const newToken = await this.authenticate();
        return newToken.accessToken;
    }
    /**
     * Returns current token from storage.
     */
    async getToken() {
        if (this.initialTokenPromise) {
            await this.initialTokenPromise;
            this.initialTokenPromise = undefined;
        }
        return this.storage.get();
    }
    /**
     * Performs password grant authentication.
     */
    async authenticate() {
        if (!this.credentials.username || !this.credentials.password) {
            throw new ParasutConfigError('username and password are required for password grant authentication');
        }
        // Prevent concurrent authentication attempts
        if (this.refreshPromise) {
            return this.refreshPromise;
        }
        this.refreshPromise = this.performPasswordGrant();
        try {
            const token = await this.refreshPromise;
            return token;
        }
        finally {
            this.refreshPromise = null;
        }
    }
    /**
     * Refreshes the token using the refresh token.
     */
    async refreshToken(refreshToken) {
        const tokenToUse = refreshToken ??
            (await this.storage.get())?.refreshToken ??
            this.credentials.refreshToken;
        if (!tokenToUse) {
            throw new ParasutAuthError([
                {
                    title: 'No Refresh Token',
                    detail: 'No refresh token available to refresh access token',
                },
            ]);
        }
        // Prevent concurrent refresh attempts
        if (this.refreshPromise) {
            return this.refreshPromise;
        }
        this.refreshPromise = this.refreshExclusively(tokenToUse);
        try {
            const token = await this.refreshPromise;
            return token;
        }
        finally {
            this.refreshPromise = null;
        }
    }
    /**
     * Clears the stored token.
     */
    async clearToken() {
        await this.storage.clear();
    }
    /**
     * Checks if a token is still valid.
     */
    isTokenValid(token) {
        if (!token.accessToken) {
            return false;
        }
        return Date.now() < token.expiresAt - this.expiryBuffer;
    }
    /**
     * Performs the password grant flow.
     */
    async performPasswordGrant() {
        const body = new URLSearchParams({
            grant_type: 'password',
            client_id: this.credentials.clientId,
            username: this.credentials.username ?? '',
            password: this.credentials.password ?? '',
            redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
        });
        return this.requestToken(withClientSecret(body, this.credentials.clientSecret));
    }
    /**
     * Refreshes under the storage lock. If another process rotated the token
     * while we were waiting, its result is used instead of the stale token.
     */
    async refreshExclusively(refreshToken) {
        const run = async () => {
            const latest = await this.storage.get();
            if (latest?.refreshToken && latest.refreshToken !== refreshToken) {
                return this.isTokenValid(latest) ? latest : this.performRefresh(latest.refreshToken);
            }
            return this.performRefresh(refreshToken);
        };
        return this.storage.withLock ? this.storage.withLock(run) : run();
    }
    /**
     * Performs the refresh token flow.
     */
    async performRefresh(refreshToken) {
        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: this.credentials.clientId,
            refresh_token: refreshToken,
        });
        return this.requestToken(withClientSecret(body, this.credentials.clientSecret));
    }
    /**
     * Makes the token request to the OAuth server.
     */
    async requestToken(body) {
        try {
            const fetchFn = this.customFetch ?? fetch;
            const proxyDispatcher = !this.fetchOptions?.['dispatcher']
                ? await getOrInitProxyDispatcher()
                : undefined;
            const headers = {
                'Content-Type': 'application/x-www-form-urlencoded',
                ...(this.fetchOptions?.headers ?? {}),
            };
            const fetchOptions = {
                ...this.fetchOptions,
                method: 'POST',
                headers,
                body: body.toString(),
            };
            if (proxyDispatcher) {
                fetchOptions['dispatcher'] = proxyDispatcher;
            }
            const response = await sendTokenRequest(fetchFn, this.tokenUrl, fetchOptions, headers, this.dpopKey);
            if (!response.ok) {
                const errorBody = await response.text();
                let errorDetail;
                try {
                    const parsed = JSON.parse(errorBody);
                    errorDetail = parsed.error_description ?? parsed.error ?? errorBody;
                }
                catch {
                    errorDetail = errorBody;
                }
                throw new ParasutAuthError([{ title: 'Authentication Failed', detail: errorDetail }], undefined, errorBody);
            }
            const data = (await response.json());
            const token = {
                accessToken: data.access_token,
                // Some servers omit refresh_token on refresh; keep the one we used
                refreshToken: data.refresh_token ?? body.get('refresh_token') ?? '',
                expiresAt: Date.now() + data.expires_in * 1000,
                tokenType: data.token_type,
            };
            // Store the new token
            await this.storage.set(token);
            return token;
        }
        catch (error) {
            if (error instanceof ParasutAuthError) {
                throw error;
            }
            if (error instanceof Error) {
                throw new ParasutNetworkError(`OAuth request failed: ${error.message}`, 'OAUTH_ERROR', error);
            }
            throw error;
        }
    }
}
export class AuthCodeManager {
    config;
    tokenUrl;
    authorizeUrl;
    storage;
    refreshPromise = null;
    initialTokenPromise;
    expiryBuffer = 60_000;
    constructor(config) {
        this.config = config;
        this.tokenUrl = config.tokenUrl ?? 'https://api.parasut.com/oauth/token';
        this.authorizeUrl = config.authorizeUrl ?? 'https://api.parasut.com/oauth/authorize';
        this.storage = config.storage ?? new MemoryTokenStorage();
        const initialAccessToken = config.accessToken;
        const initialRefreshToken = config.refreshToken;
        if (initialAccessToken || initialRefreshToken) {
            const initialToken = {
                accessToken: initialAccessToken ?? '',
                refreshToken: initialRefreshToken ?? '',
                expiresAt: initialAccessToken
                    ? Date.now() + (config.expiresIn ?? 7200) * 1000
                    : 0,
                tokenType: 'bearer',
            };
            this.initialTokenPromise = preloadToken(this.storage, initialToken);
        }
    }
    /**
     * Generates the authorization URL for the user to visit.
     */
    getAuthorizationUrl(state, codeChallenge) {
        const params = new URLSearchParams({
            client_id: this.config.clientId,
            redirect_uri: this.config.redirectUri,
            response_type: 'code',
        });
        if (state) {
            params.set('state', state);
        }
        if (codeChallenge) {
            params.set('code_challenge', codeChallenge);
            params.set('code_challenge_method', 'S256');
        }
        if (this.config.scope) {
            params.set('scope', this.config.scope);
        }
        return `${this.authorizeUrl}?${params.toString()}`;
    }
    /**
     * Exchanges an authorization code for tokens.
     */
    async exchangeCode(code, codeVerifier) {
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: this.config.clientId,
            code,
            redirect_uri: this.config.redirectUri,
        });
        if (codeVerifier) {
            body.set('code_verifier', codeVerifier);
        }
        return this.requestToken(withClientSecret(body, this.config.clientSecret));
    }
    /**
     * Returns a valid access token, refreshing if necessary.
     */
    async getValidToken() {
        if (this.initialTokenPromise) {
            await this.initialTokenPromise;
            this.initialTokenPromise = undefined;
        }
        const token = await this.storage.get();
        if (token && this.isTokenValid(token)) {
            return token.accessToken;
        }
        if (this.refreshPromise) {
            const refreshedToken = await this.refreshPromise;
            return refreshedToken.accessToken;
        }
        if (token?.refreshToken) {
            const newToken = await this.refreshToken(token.refreshToken);
            return newToken.accessToken;
        }
        throw new ParasutAuthError([{ title: 'No Valid Token', detail: 'No token available. Please authenticate first.' }]);
    }
    /**
     * Refreshes the token using the refresh token.
     */
    async refreshToken(refreshToken) {
        if (this.refreshPromise) {
            return this.refreshPromise;
        }
        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: this.config.clientId,
            refresh_token: refreshToken,
        });
        this.refreshPromise = this.requestToken(withClientSecret(body, this.config.clientSecret));
        try {
            return await this.refreshPromise;
        }
        finally {
            this.refreshPromise = null;
        }
    }
    async clearToken() {
        await this.storage.clear();
    }
    isTokenValid(token) {
        if (!token.accessToken) {
            return false;
        }
        return Date.now() < token.expiresAt - this.expiryBuffer;
    }
    async requestToken(body) {
        try {
            const fetchFn = this.config.fetch ?? fetch;
            const proxyDispatcher = !this.config.fetchOptions?.['dispatcher']
                ? await getOrInitProxyDispatcher()
                : undefined;
            const headers = {
                'Content-Type': 'application/x-www-form-urlencoded',
                ...(this.config.fetchOptions?.headers ?? {}),
            };
            const fetchOptions = {
                ...this.config.fetchOptions,
                method: 'POST',
                headers,
                body: body.toString(),
            };
            if (proxyDispatcher) {
                fetchOptions['dispatcher'] = proxyDispatcher;
            }
            const response = await sendTokenRequest(fetchFn, this.tokenUrl, fetchOptions, headers, this.config.dpopKey);
            if (!response.ok) {
                const errorBody = await response.text();
                let errorDetail;
                try {
                    const parsed = JSON.parse(errorBody);
                    errorDetail = parsed.error_description ?? parsed.error ?? errorBody;
                }
                catch {
                    errorDetail = errorBody;
                }
                throw new ParasutAuthError([{ title: 'Authentication Failed', detail: errorDetail }], undefined, errorBody);
            }
            const data = (await response.json());
            const token = {
                accessToken: data.access_token,
                refreshToken: data.refresh_token ?? body.get('refresh_token') ?? '',
                expiresAt: Date.now() + data.expires_in * 1000,
                tokenType: data.token_type,
            };
            await this.storage.set(token);
            return token;
        }
        catch (error) {
            if (error instanceof ParasutAuthError) {
                throw error;
            }
            if (error instanceof Error) {
                throw new ParasutNetworkError(`OAuth request failed: ${error.message}`, 'OAUTH_ERROR', error);
            }
            throw error;
        }
    }
}
//# sourceMappingURL=OAuth.js.map