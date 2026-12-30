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
import { type DpopKey } from './DPoP.js';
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
    expiresAt: number;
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
/**
 * Well-known token/authorize endpoints of the new Paraşüt identity server
 * (Keycloak-based). Used by clients registered on the new developer portal.
 */
export declare const PARASUT_ID_TOKEN_URL = "https://id.parasut.com/realms/parasut/protocol/openid-connect/token";
export declare const PARASUT_ID_AUTHORIZE_URL = "https://id.parasut.com/realms/parasut/protocol/openid-connect/auth";
export interface PkcePair {
    codeVerifier: string;
    codeChallenge: string;
    codeChallengeMethod: 'S256';
}
/**
 * Generates a PKCE code verifier and its S256 challenge (RFC 7636).
 */
export declare function generatePkcePair(): PkcePair;
export declare class MemoryTokenStorage implements TokenStorage {
    private token;
    get(): Promise<OAuthToken | null>;
    set(token: OAuthToken): Promise<void>;
    clear(): Promise<void>;
}
export declare class OAuthManager {
    private readonly tokenUrl;
    private readonly credentials;
    private readonly storage;
    private readonly customFetch?;
    private readonly fetchOptions?;
    private readonly dpopKey?;
    private refreshPromise;
    private initialTokenPromise?;
    /**
     * Buffer time before token expiry to trigger refresh (60 seconds)
     */
    private readonly expiryBuffer;
    constructor(credentials: OAuthCredentials, options?: OAuthOptions);
    /**
     * Returns a valid access token, refreshing if necessary.
     * Handles concurrent refresh requests to prevent multiple refreshes.
     */
    getValidToken(): Promise<string>;
    /**
     * Returns current token from storage.
     */
    getToken(): Promise<OAuthToken | null>;
    /**
     * Performs password grant authentication.
     */
    authenticate(): Promise<OAuthToken>;
    /**
     * Refreshes the token using the refresh token.
     */
    refreshToken(refreshToken?: string): Promise<OAuthToken>;
    /**
     * Clears the stored token.
     */
    clearToken(): Promise<void>;
    /**
     * Checks if a token is still valid.
     */
    private isTokenValid;
    /**
     * Performs the password grant flow.
     */
    private performPasswordGrant;
    /**
     * Refreshes under the storage lock. If another process rotated the token
     * while we were waiting, its result is used instead of the stale token.
     */
    private refreshExclusively;
    /**
     * Performs the refresh token flow.
     */
    private performRefresh;
    /**
     * Makes the token request to the OAuth server.
     */
    private requestToken;
}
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
export declare class AuthCodeManager {
    private readonly config;
    private readonly tokenUrl;
    private readonly authorizeUrl;
    private readonly storage;
    private refreshPromise;
    private initialTokenPromise?;
    private readonly expiryBuffer;
    constructor(config: AuthCodeConfig);
    /**
     * Generates the authorization URL for the user to visit.
     */
    getAuthorizationUrl(state?: string, codeChallenge?: string): string;
    /**
     * Exchanges an authorization code for tokens.
     */
    exchangeCode(code: string, codeVerifier?: string): Promise<OAuthToken>;
    /**
     * Returns a valid access token, refreshing if necessary.
     */
    getValidToken(): Promise<string>;
    /**
     * Refreshes the token using the refresh token.
     */
    refreshToken(refreshToken: string): Promise<OAuthToken>;
    clearToken(): Promise<void>;
    private isTokenValid;
    private requestToken;
}
//# sourceMappingURL=OAuth.d.ts.map