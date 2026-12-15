/**
 * Configuration
 *
 * Loads configuration from environment variables.
 * All Paraşüt credentials must be provided via environment.
 */
export interface ParasutConfig {
    companyId?: number;
    clientId?: string;
    clientSecret?: string;
    username?: string;
    password?: string;
    accessToken?: string;
    refreshToken?: string;
    baseUrl?: string;
    /** OAuth token endpoint (new developer-portal clients use id.parasut.com) */
    tokenUrl?: string;
    /** JSON file where rotating OAuth tokens are persisted between restarts */
    tokenFile?: string;
}
export interface HttpServerConfig {
    port: number;
    host: string;
    apiKey?: string | undefined;
    corsOrigin?: string | undefined;
    publicUrl?: string | undefined;
    oauthEnabled?: boolean | undefined;
}
export interface ServerConfig {
    parasut: ParasutConfig;
    debug: boolean;
    http?: HttpServerConfig;
}
/**
 * Loads configuration from environment variables.
 *
 * Supported authentication methods:
 * 1. Token-based:
 *    - PARASUT_ACCESS_TOKEN: Static OAuth access token
 *    - PARASUT_REFRESH_TOKEN: OAuth refresh token
 * 2. Password grant:
 *    - PARASUT_CLIENT_ID: OAuth client ID
 *    - PARASUT_CLIENT_SECRET: OAuth client secret
 *    - PARASUT_USERNAME: Your Paraşüt username (email)
 *    - PARASUT_PASSWORD: Your Paraşüt password
 * 3. Public client (new developer portal, PKCE, no client secret):
 *    - PARASUT_CLIENT_ID: OAuth client ID
 *    - PARASUT_TOKEN_URL: https://id.parasut.com/realms/parasut/protocol/openid-connect/token
 *    - PARASUT_TOKEN_FILE: Token file written by `parasut-mcp login`
 *
 * Additional environment variables:
 * - PARASUT_COMPANY_ID: Your Paraşüt company ID (firma ID, integer)
 * - PARASUT_BASE_URL: API base URL (default: https://api.parasut.com/v4)
 * - PARASUT_TOKEN_URL: OAuth token endpoint (default: https://api.parasut.com/oauth/token)
 * - PARASUT_TOKEN_FILE: Persist rotating tokens to this JSON file
 * - DEBUG: Enable debug logging (default: false)
 */
export declare function loadConfig(): ServerConfig;
/**
 * Validates that all required configuration is present.
 * Call this early to fail fast on missing config.
 */
export declare function validateConfig(config: ServerConfig): void;
//# sourceMappingURL=config.d.ts.map