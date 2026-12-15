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

function getEnv(name: string, required: true): string;
function getEnv(name: string, required?: false): string | undefined;
function getEnv(name: string, required = false): string | undefined {
  const value = process.env[name];
  if (required && !value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function getEnvInt(name: string, required: true): number;
function getEnvInt(name: string, required?: false): number | undefined;
function getEnvInt(name: string, required = false): number | undefined {
  const value = getEnv(name, required as true);
  if (value === undefined || value === '') return undefined;
  const parsed = parseInt(value, 10);
  if (isNaN(parsed)) {
    throw new Error(`Environment variable ${name} must be a valid integer`);
  }
  return parsed;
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
export function loadConfig(): ServerConfig {
  const companyId = getEnvInt('PARASUT_COMPANY_ID');
  const clientId = getEnv('PARASUT_CLIENT_ID');
  const clientSecret = getEnv('PARASUT_CLIENT_SECRET');
  const username = getEnv('PARASUT_USERNAME');
  const password = getEnv('PARASUT_PASSWORD');
  const accessToken = getEnv('PARASUT_ACCESS_TOKEN');
  const refreshToken = getEnv('PARASUT_REFRESH_TOKEN');
  const baseUrl = getEnv('PARASUT_BASE_URL');
  const tokenUrl = getEnv('PARASUT_TOKEN_URL');
  const tokenFile = getEnv('PARASUT_TOKEN_FILE');

  const hasToken = Boolean(accessToken || refreshToken || tokenFile);
  const hasPasswordCredentials = Boolean(username && password);

  if (!hasToken && !hasPasswordCredentials) {
    throw new Error(
      'At least one authentication method must be provided: (PARASUT_ACCESS_TOKEN / PARASUT_REFRESH_TOKEN / PARASUT_TOKEN_FILE) or (PARASUT_USERNAME and PARASUT_PASSWORD)'
    );
  }

  const port = getEnvInt('PORT') ?? getEnvInt('MCP_PORT') ?? 3000;
  const host = getEnv('HOST') ?? getEnv('MCP_HOST') ?? '0.0.0.0';
  const apiKey = getEnv('MCP_API_KEY') ?? getEnv('MCP_HTTP_TOKEN');
  const corsOrigin = getEnv('MCP_CORS_ORIGIN') ?? '*';

  return {
    parasut: {
      ...(companyId !== undefined && { companyId }),
      ...(clientId !== undefined && { clientId }),
      ...(clientSecret !== undefined && { clientSecret }),
      ...(username !== undefined && { username }),
      ...(password !== undefined && { password }),
      ...(accessToken !== undefined && { accessToken }),
      ...(refreshToken !== undefined && { refreshToken }),
      ...(baseUrl !== undefined && { baseUrl }),
      ...(tokenUrl !== undefined && { tokenUrl }),
      ...(tokenFile !== undefined && { tokenFile }),
    },
    debug: getEnv('DEBUG') === 'true',
    http: {
      port,
      host,
      ...(apiKey && { apiKey }),
      corsOrigin,
      publicUrl: getEnv('MCP_PUBLIC_URL') || getEnv('MCP_URL'),
      oauthEnabled: getEnv('MCP_OAUTH_ENABLED') !== 'false',
    },
  };
}

/**
 * Validates that all required configuration is present.
 * Call this early to fail fast on missing config.
 */
export function validateConfig(config: ServerConfig): void {
  const { parasut } = config;

  if (parasut.companyId !== undefined && parasut.companyId <= 0) {
    throw new Error('PARASUT_COMPANY_ID must be a positive integer');
  }

  const hasToken = Boolean(parasut.accessToken || parasut.refreshToken || parasut.tokenFile);
  const hasPasswordCredentials = Boolean(parasut.username && parasut.password);

  if (!hasToken && !hasPasswordCredentials) {
    throw new Error(
      'At least one authentication method must be provided: (accessToken/refreshToken/tokenFile) or (username and password)'
    );
  }

  if (parasut.tokenFile && !parasut.clientId) {
    throw new Error('PARASUT_CLIENT_ID is required when PARASUT_TOKEN_FILE is set');
  }

  if (hasPasswordCredentials) {
    if (!parasut.username?.trim()) {
      throw new Error('PARASUT_USERNAME cannot be empty');
    }
    if (!parasut.password?.trim()) {
      throw new Error('PARASUT_PASSWORD cannot be empty');
    }
    if (parasut.clientId !== undefined && !parasut.clientId.trim()) {
      throw new Error('PARASUT_CLIENT_ID cannot be empty');
    }
    if (parasut.clientSecret !== undefined && !parasut.clientSecret.trim()) {
      throw new Error('PARASUT_CLIENT_SECRET cannot be empty');
    }
  }
}
