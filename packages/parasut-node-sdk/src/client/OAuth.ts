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
import { createDpopProof, type DpopKey } from './DPoP.js';

// ============================================================================
// Types
// ============================================================================

export interface OAuthCredentials {
  clientId: string;
  /**
   * Client secret. Required for confidential clients and for the password grant.
   * Omit for public clients (PKCE), which have no secret.
   */
  clientSecret?: string | undefined;
  username?: string | undefined;
  password?: string | undefined;
  refreshToken?: string | undefined;
}

export interface OAuthOptions {
  tokenUrl?: string | undefined;
  /** Key for DPoP proofs on token requests (public clients of the new identity server). */
  dpopKey?: DpopKey | undefined;
  storage?: TokenStorage | undefined;
  accessToken?: string | undefined;
  refreshToken?: string | undefined;
  expiresIn?: number | undefined;
  fetch?: typeof fetch | undefined;
  fetchOptions?: (RequestInit & Record<string, any>) | undefined;
}

export interface OAuthToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // Unix timestamp in milliseconds
  tokenType: string;
}

/**
 * Interface for pluggable token storage.
 * Implement this to persist tokens (e.g., to Redis, file, etc.)
 */
export interface TokenStorage {
  get(): Promise<OAuthToken | null>;
  set(token: OAuthToken): Promise<void>;
  clear(): Promise<void>;
  /**
   * Optional: runs `fn` under a lock shared by every process using the storage,
   * so that a rotating refresh token is never used twice.
   */
  withLock?<T>(fn: () => Promise<T>): Promise<T>;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Well-known token/authorize endpoints of the new Paraşüt identity server
 * (Keycloak-based). Used by clients registered on the new developer portal.
 */
export const PARASUT_ID_TOKEN_URL =
  'https://id.parasut.com/realms/parasut/protocol/openid-connect/token';
export const PARASUT_ID_AUTHORIZE_URL =
  'https://id.parasut.com/realms/parasut/protocol/openid-connect/auth';

/**
 * Adds `client_secret` to a token request body only when a secret exists.
 * Public clients must not send an empty secret.
 */
function withClientSecret(body: URLSearchParams, clientSecret?: string): URLSearchParams {
  if (clientSecret) {
    body.set('client_secret', clientSecret);
  }
  return body;
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
}

/**
 * Generates a PKCE code verifier and its S256 challenge (RFC 7636).
 */
export function generatePkcePair(): PkcePair {
  // 32 random bytes -> 43 base64url chars (the minimum allowed length)
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' };
}

// ============================================================================
// In-Memory Token Storage
// ============================================================================

export class MemoryTokenStorage implements TokenStorage {
  private token: OAuthToken | null = null;

  async get(): Promise<OAuthToken | null> {
    return this.token;
  }

  async set(token: OAuthToken): Promise<void> {
    this.token = token;
  }

  async clear(): Promise<void> {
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
async function preloadToken(storage: TokenStorage, token: OAuthToken): Promise<void> {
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
async function sendTokenRequest(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  headers: Record<string, string>,
  dpopKey: DpopKey | undefined
): Promise<Response> {
  if (!dpopKey) return fetchFn(url, init);
  let nonce: string | undefined;
  for (let attempt = 0; ; attempt++) {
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
  private readonly tokenUrl: string;
  private readonly credentials: OAuthCredentials;
  private readonly storage: TokenStorage;
  private readonly customFetch?: typeof fetch | undefined;
  private readonly fetchOptions?: (RequestInit & Record<string, any>) | undefined;
  private readonly dpopKey?: DpopKey | undefined;
  private refreshPromise: Promise<OAuthToken> | null = null;
  private initialTokenPromise?: Promise<void> | undefined;

  /**
   * Buffer time before token expiry to trigger refresh (60 seconds)
   */
  private readonly expiryBuffer = 60_000;

  constructor(
    credentials: OAuthCredentials,
    options?: OAuthOptions
  ) {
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

    const hasInitialToken = Boolean(
      options?.refreshToken ||
      credentials.refreshToken ||
      options?.accessToken
    );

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
      const initialToken: OAuthToken = {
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
  async getValidToken(): Promise<string> {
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
      } catch (error) {
        // If refresh fails, fall through to password grant ONLY if credentials are provided
        if (this.credentials.username && this.credentials.password) {
          console.warn('Token refresh failed, attempting password grant');
        } else {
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
  async getToken(): Promise<OAuthToken | null> {
    if (this.initialTokenPromise) {
      await this.initialTokenPromise;
      this.initialTokenPromise = undefined;
    }
    return this.storage.get();
  }

  /**
   * Performs password grant authentication.
   */
  async authenticate(): Promise<OAuthToken> {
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
    } finally {
      this.refreshPromise = null;
    }
  }

  /**
   * Refreshes the token using the refresh token.
   */
  async refreshToken(refreshToken?: string): Promise<OAuthToken> {
    const tokenToUse =
      refreshToken ??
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
    } finally {
      this.refreshPromise = null;
    }
  }

  /**
   * Clears the stored token.
   */
  async clearToken(): Promise<void> {
    await this.storage.clear();
  }

  /**
   * Checks if a token is still valid.
   */
  private isTokenValid(token: OAuthToken): boolean {
    if (!token.accessToken) {
      return false;
    }
    return Date.now() < token.expiresAt - this.expiryBuffer;
  }

  /**
   * Performs the password grant flow.
   */
  private async performPasswordGrant(): Promise<OAuthToken> {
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
  private async refreshExclusively(refreshToken: string): Promise<OAuthToken> {
    const run = async (): Promise<OAuthToken> => {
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
  private async performRefresh(refreshToken: string): Promise<OAuthToken> {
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
  private async requestToken(body: URLSearchParams): Promise<OAuthToken> {
    try {
      const fetchFn = this.customFetch ?? fetch;
      const proxyDispatcher = !this.fetchOptions?.['dispatcher']
        ? await getOrInitProxyDispatcher()
        : undefined;

      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...((this.fetchOptions?.headers as Record<string, string> | undefined) ?? {}),
      };

      const fetchOptions: RequestInit = {
        ...this.fetchOptions,
        method: 'POST',
        headers,
        body: body.toString(),
      };

      if (proxyDispatcher) {
        (fetchOptions as Record<string, unknown>)['dispatcher'] = proxyDispatcher;
      }

      const response = await sendTokenRequest(fetchFn, this.tokenUrl, fetchOptions, headers, this.dpopKey);

      if (!response.ok) {
        const errorBody = await response.text();
        let errorDetail: string;
        try {
          const parsed = JSON.parse(errorBody);
          errorDetail = parsed.error_description ?? parsed.error ?? errorBody;
        } catch {
          errorDetail = errorBody;
        }

        throw new ParasutAuthError(
          [{ title: 'Authentication Failed', detail: errorDetail }],
          undefined,
          errorBody
        );
      }

      const data = (await response.json()) as TokenResponse;

      const token: OAuthToken = {
        accessToken: data.access_token,
        // Some servers omit refresh_token on refresh; keep the one we used
        refreshToken: data.refresh_token ?? body.get('refresh_token') ?? '',
        expiresAt: Date.now() + data.expires_in * 1000,
        tokenType: data.token_type,
      };

      // Store the new token
      await this.storage.set(token);

      return token;
    } catch (error) {
      if (error instanceof ParasutAuthError) {
        throw error;
      }

      if (error instanceof Error) {
        throw new ParasutNetworkError(
          `OAuth request failed: ${error.message}`,
          'OAUTH_ERROR',
          error
        );
      }

      throw error;
    }
  }
}

// ============================================================================
// Authorization Code Flow (for web applications)
// ============================================================================

export interface AuthCodeConfig {
  clientId: string;
  /** Omit for public clients (PKCE only). */
  clientSecret?: string | undefined;
  /** Space-separated OAuth scopes to request (optional). */
  scope?: string | undefined;
  redirectUri: string;
  tokenUrl?: string | undefined;
  /** Key for DPoP proofs on token requests (public clients of the new identity server). */
  dpopKey?: DpopKey | undefined;
  authorizeUrl?: string | undefined;
  storage?: TokenStorage | undefined;
  accessToken?: string | undefined;
  refreshToken?: string | undefined;
  expiresIn?: number | undefined;
  fetch?: typeof fetch | undefined;
  fetchOptions?: (RequestInit & Record<string, any>) | undefined;
}

export class AuthCodeManager {
  private readonly config: AuthCodeConfig;
  private readonly tokenUrl: string;
  private readonly authorizeUrl: string;
  private readonly storage: TokenStorage;
  private refreshPromise: Promise<OAuthToken> | null = null;
  private initialTokenPromise?: Promise<void> | undefined;
  private readonly expiryBuffer = 60_000;

  constructor(config: AuthCodeConfig) {
    this.config = config;
    this.tokenUrl = config.tokenUrl ?? 'https://api.parasut.com/oauth/token';
    this.authorizeUrl = config.authorizeUrl ?? 'https://api.parasut.com/oauth/authorize';
    this.storage = config.storage ?? new MemoryTokenStorage();

    const initialAccessToken = config.accessToken;
    const initialRefreshToken = config.refreshToken;

    if (initialAccessToken || initialRefreshToken) {
      const initialToken: OAuthToken = {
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
  getAuthorizationUrl(state?: string, codeChallenge?: string): string {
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
  async exchangeCode(code: string, codeVerifier?: string): Promise<OAuthToken> {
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
  async getValidToken(): Promise<string> {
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

    throw new ParasutAuthError(
      [{ title: 'No Valid Token', detail: 'No token available. Please authenticate first.' }]
    );
  }

  /**
   * Refreshes the token using the refresh token.
   */
  async refreshToken(refreshToken: string): Promise<OAuthToken> {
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
    } finally {
      this.refreshPromise = null;
    }
  }

  async clearToken(): Promise<void> {
    await this.storage.clear();
  }

  private isTokenValid(token: OAuthToken): boolean {
    if (!token.accessToken) {
      return false;
    }
    return Date.now() < token.expiresAt - this.expiryBuffer;
  }

  private async requestToken(body: URLSearchParams): Promise<OAuthToken> {
    try {
      const fetchFn = this.config.fetch ?? fetch;
      const proxyDispatcher = !this.config.fetchOptions?.['dispatcher']
        ? await getOrInitProxyDispatcher()
        : undefined;

      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...((this.config.fetchOptions?.headers as Record<string, string> | undefined) ?? {}),
      };

      const fetchOptions: RequestInit = {
        ...this.config.fetchOptions,
        method: 'POST',
        headers,
        body: body.toString(),
      };

      if (proxyDispatcher) {
        (fetchOptions as Record<string, unknown>)['dispatcher'] = proxyDispatcher;
      }

      const response = await sendTokenRequest(fetchFn, this.tokenUrl, fetchOptions, headers, this.config.dpopKey);

      if (!response.ok) {
        const errorBody = await response.text();
        let errorDetail: string;
        try {
          const parsed = JSON.parse(errorBody);
          errorDetail = parsed.error_description ?? parsed.error ?? errorBody;
        } catch {
          errorDetail = errorBody;
        }

        throw new ParasutAuthError(
          [{ title: 'Authentication Failed', detail: errorDetail }],
          undefined,
          errorBody
        );
      }

      const data = (await response.json()) as TokenResponse;

      const token: OAuthToken = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? body.get('refresh_token') ?? '',
        expiresAt: Date.now() + data.expires_in * 1000,
        tokenType: data.token_type,
      };

      await this.storage.set(token);
      return token;
    } catch (error) {
      if (error instanceof ParasutAuthError) {
        throw error;
      }
      if (error instanceof Error) {
        throw new ParasutNetworkError(
          `OAuth request failed: ${error.message}`,
          'OAUTH_ERROR',
          error
        );
      }
      throw error;
    }
  }
}
